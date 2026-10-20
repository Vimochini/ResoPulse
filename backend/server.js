const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');

const PORT = process.env.PORT || 3000;
const MONGO_URL = process.env.MONGO_URL || 'mongodb://127.0.0.1:27017';
const DB_NAME = process.env.DB_NAME || 'resopulse';
const PYTHON = process.env.PYTHON || 'python3';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// Admin password policy: 12+ characters with a lowercase letter, an uppercase letter, a digit and a symbol
const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$/;
const ADMIN_ENABLED = PASSWORD_RULE.test(ADMIN_PASSWORD);

// Allowed answers for each registration question (must match the options in index.html)
const OPTIONS = {
  visualImpairment: ['none', 'low vision', 'colour blindness', 'blind', 'other', 'prefer not to say'],
  hearingImpairment: ['none', 'mild', 'moderate', 'severe', 'deaf', 'other', 'prefer not to say'],
  phenotype: ['control', 'associator', 'projector'],
  musicalTraining: ['none', 'some', 'trained'],
  absolutePitch: ['yes', 'no', 'unsure'],
  chromesthesia: ['no', 'yes', 'unsure']
};
const SHAPES = ['circle', 'square', 'triangle', 'star', 'other'];
const CONSENT_VERSION = '1.3'; // change whenever the agreement text in index.html changes
const ADMIN_TOKEN_TTL = 8 * 60 * 60 * 1000; // admin sessions last 8 hours
const LOGIN_LIMIT = { attempts: 5, lockMs: 15 * 60 * 1000 };
// Screening, taken once before the first trial (must match screening.js).
// Headphone check: Woods et al. (2017); 6 trials, pass with 5 or more (the authors' recommendation).
// Colour screen: control plate read and at most 1 miss.
const SCREENING = { headphoneTrials: 6, headphonePass: 5, colourPlates: 5, colourMaxMisses: 1 };
const PARTICIPANT_FIELDS = { name: 1, chromesthesia: 1, 'screening.at': 1 };

// Curated clips: NSynth test split (Google Inc., CC BY 4.0). Audio in audio/, metadata in database/tracks.json.
const TRACKS = require('../database/tracks.json');
const TRACK_IDS = new Set(TRACKS.map((t) => t.trackId));

const adminTokens = new Map(); // token -> expiry time
const failedLogins = new Map(); // ip -> { count, until }
let tracks;
let responses;
let participants;
let trials;

const app = express();
app.use(express.json({ limit: '10kb' }));

// Basic hardening headers on every response
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
  next();
});

// Only the pages, scripts, styles and audio are public; server code and data are not
const PUBLIC_FILES = ['index.html', 'screening.html', 'player.html', 'analysis.html', 'style.css',
  'common.js', 'landing.js', 'screening.js', 'app.js', 'admin.js', 'favicon.png'];
const FRONTEND = path.join(__dirname, '..', 'frontend');
app.get('/', (req, res) => res.sendFile(path.join(FRONTEND, 'index.html')));
PUBLIC_FILES.forEach((file) => app.get(`/${file}`, (req, res) => res.sendFile(path.join(FRONTEND, file))));
app.use('/audio', express.static(path.join(__dirname, '..', 'audio')));

// Wraps async routes so any unexpected error becomes a 500 in one place
const route = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error(err);
  res.status(500).json({ error: 'server error' });
});

const isNumIn = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const cleanEmail = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const isEmail = (s) => s.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const toId = (s) => (typeof s === 'string' && ObjectId.isValid(s) ? new ObjectId(s) : null);
// An "other" answer carries a short description; any other answer stores none
const detailFor = (choice, text, max) => (choice === 'other' && typeof text === 'string' ? text.trim().slice(0, max) : '');
const isCount = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
const publicParticipant = (p) => ({
  id: p._id.toHexString(),
  name: p.name,
  chromesthesia: p.chromesthesia || 'unknown',
  screened: Boolean(p.screening)
});

// Browser and display details sent by the page; anything unexpected is dropped
function cleanDevice(d) {
  if (!d || typeof d !== 'object') return null;
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
  const num = (v, min, max) => (isNumIn(v, min, max) ? v : null);
  return {
    userAgent: text(d.userAgent, 300),
    screen: text(d.screen, 20),
    pixelRatio: num(d.pixelRatio, 0.25, 8),
    colorDepth: num(d.colorDepth, 1, 64),
    gamut: ['srgb', 'p3', 'rec2020'].includes(d.gamut) ? d.gamut : null,
    sampleRate: num(d.sampleRate, 8000, 384000)
  };
}

// Returns { doc } with cleaned values, or { error }
function cleanParticipant(b) {
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  const email = cleanEmail(b.email);
  if (!name || name.length > 60) return { error: 'name is required (max 60)' };
  if (!Number.isInteger(b.age) || b.age < 10 || b.age > 120) return { error: 'age must be 10-120' };
  if (!isEmail(email)) return { error: 'valid email is required' };
  for (const [field, allowed] of Object.entries(OPTIONS)) {
    if (!allowed.includes(b[field])) return { error: `invalid ${field}` };
  }
  if (b.consent !== true) return { error: 'consent is required' };

  const visualImpairmentDetail = detailFor(b.visualImpairment, b.visualImpairmentDetail, 100);
  const hearingImpairmentDetail = detailFor(b.hearingImpairment, b.hearingImpairmentDetail, 100);
  if (b.visualImpairment === 'other' && !visualImpairmentDetail) return { error: 'please describe the visual impairment' };
  if (b.hearingImpairment === 'other' && !hearingImpairmentDetail) return { error: 'please describe the hearing impairment' };

  const doc = { name, age: b.age, email, visualImpairmentDetail, hearingImpairmentDetail };
  for (const field of Object.keys(OPTIONS)) doc[field] = b[field];
  doc.consent = { accepted: true, version: CONSENT_VERSION, at: new Date() };
  doc.createdAt = new Date();
  return { doc };
}

// Returns { doc } with cleaned values, or { error }
function cleanResponse(b) {
  const participantId = toId(b.participantId);
  if (!participantId) return { error: 'invalid participantId' };
  if (!TRACK_IDS.has(b.trackId)) return { error: 'unknown track' };
  if (!isNumIn(b.hue, 0, 360)) return { error: 'hue must be 0-360' };
  if (!isNumIn(b.saturation, 0, 100)) return { error: 'saturation must be 0-100' };
  if (!isNumIn(b.lightness, 0, 100)) return { error: 'lightness must be 0-100' };
  if (!isNumIn(b.speed, 1, 10)) return { error: 'speed must be 1-10' };
  if (typeof b.hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(b.hex)) return { error: 'invalid hex' };
  if (![b.bass, b.treble, b.level].every((v) => isNumIn(v, 0, 1))) return { error: 'audio features must be 0-1' };
  if (b.shape !== 'none' && !SHAPES.includes(b.shape)) return { error: 'invalid shape' };
  // Lightness slider range used for this answer (the bounds of the censored model)
  if (!isNumIn(b.lightnessMin, 0, 100) || !isNumIn(b.lightnessMax, 0, 100) || b.lightnessMin >= b.lightnessMax) {
    return { error: 'invalid lightness range' };
  }
  const shapeDetail = detailFor(b.shape, b.shapeDetail, 40);
  if (b.shape === 'other' && !shapeDetail) return { error: 'please describe the shape' };
  // Where the shape marker sat when the answer was saved; null when no shape is shown
  if (b.shapeBandHz != null && !isNumIn(b.shapeBandHz, 20, 20000)) return { error: 'shapeBandHz must be 20-20000' };
  if (b.shapeAmplitude != null && !isNumIn(b.shapeAmplitude, 0, 1)) return { error: 'shapeAmplitude must be 0-1' };

  return {
    doc: {
      participantId,
      trackId: b.trackId,
      hue: Math.round(b.hue),
      saturation: Math.round(b.saturation),
      lightness: Math.round(b.lightness),
      speed: Math.round(b.speed),
      hex: b.hex.toLowerCase(),
      lightnessMin: b.lightnessMin,
      lightnessMax: b.lightnessMax,
      shape: b.shape,
      shapeDetail: shapeDetail || null,
      shapeBandHz: b.shapeBandHz == null ? null : Math.round(b.shapeBandHz),
      shapeAmplitude: b.shapeAmplitude == null ? null : Number(b.shapeAmplitude.toFixed(3)),
      bass: Number(b.bass.toFixed(4)),
      treble: Number(b.treble.toFixed(4)),
      level: Number(b.level.toFixed(4)),
      device: cleanDevice(b.device)
    }
  };
}

// ---------- Participants ----------

// Returning participant: the email is enough to sign back in. An unknown email is a normal answer
// ({ registered: false }), not an error, because it simply leads to the registration form.
app.post('/api/participants/lookup', route(async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!isEmail(email)) return res.status(400).json({ error: 'valid email is required' });
  const p = await participants.findOne({ email }, { projection: PARTICIPANT_FIELDS });
  res.json(p ? { registered: true, ...publicParticipant(p) } : { registered: false });
}));

// New participant registration with consent
app.post('/api/participants', route(async (req, res) => {
  const { doc, error } = cleanParticipant(req.body);
  if (error) return res.status(400).json({ error });
  if (await participants.countDocuments({ email: doc.email }, { limit: 1 })) {
    return res.status(409).json({ error: 'email already registered' });
  }
  const { insertedId } = await participants.insertOne(doc);
  res.status(201).json(publicParticipant({ _id: insertedId, ...doc }));
}));

// Confirms a stored participant id (lets returning visitors skip sign-in)
app.get('/api/participants/:id', route(async (req, res) => {
  const _id = toId(req.params.id);
  const p = _id && await participants.findOne({ _id }, { projection: PARTICIPANT_FIELDS });
  if (!p) return res.status(404).json({ error: 'not found' });
  res.json(publicParticipant(p));
}));

// Screening results, saved once; it cannot be retaken, so a failed screen cannot be repeated until it passes
app.post('/api/participants/:id/screening', route(async (req, res) => {
  const _id = toId(req.params.id);
  const b = req.body;
  if (!_id) return res.status(404).json({ error: 'not found' });
  if (b.volumeSet !== true) return res.status(400).json({ error: 'volume set-up is required' });
  if (!isCount(b.headphonesCorrect, SCREENING.headphoneTrials)) return res.status(400).json({ error: 'invalid headphonesCorrect' });
  if (!isCount(b.colourCorrect, SCREENING.colourPlates)) return res.status(400).json({ error: 'invalid colourCorrect' });
  if (typeof b.colourControlCorrect !== 'boolean') return res.status(400).json({ error: 'invalid colourControlCorrect' });

  const screening = {
    headphones: {
      correct: b.headphonesCorrect,
      total: SCREENING.headphoneTrials,
      passed: b.headphonesCorrect >= SCREENING.headphonePass
    },
    colourVision: {
      controlCorrect: b.colourControlCorrect,
      correct: b.colourCorrect,
      total: SCREENING.colourPlates,
      passed: b.colourControlCorrect && SCREENING.colourPlates - b.colourCorrect <= SCREENING.colourMaxMisses
    },
    device: cleanDevice(b.device),
    at: new Date()
  };
  const { matchedCount } = await participants.updateOne({ _id, screening: { $exists: false } }, { $set: { screening } });
  if (!matchedCount) {
    const exists = await participants.countDocuments({ _id }, { limit: 1 });
    return res.status(exists ? 409 : 404).json({ error: exists ? 'screening already completed' : 'not found' });
  }
  res.status(201).json({ ok: true });
}));

// ---------- Tracks and responses ----------

app.get('/api/tracks', (req, res) => res.json(TRACKS));

app.post('/api/responses', route(async (req, res) => {
  const { doc, error } = cleanResponse(req.body);
  if (error) return res.status(400).json({ error });

  const person = await participants.findOne({ _id: doc.participantId }, { projection: PARTICIPANT_FIELDS });
  if (!person) return res.status(401).json({ error: 'unknown participant' });
  if (!person.screening) return res.status(403).json({ error: 'complete the screening first' });

  // Shapes are a chromesthesia-only option; everyone else saves "none"
  const canChooseShape = person.chromesthesia === 'yes';
  if (canChooseShape !== (doc.shape !== 'none')) {
    return res.status(400).json({ error: canChooseShape ? 'choose a shape' : 'shape not available' });
  }

  const now = new Date();
  // One answer per participant and track: a new save overwrites the earlier one...
  await responses.updateOne(
    { participantId: doc.participantId, trackId: doc.trackId },
    { $set: { ...doc, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );
  // ...and every save is also kept in the trial log, for re-test consistency
  await trials.insertOne({ ...doc, savedAt: now });
  res.status(201).json({ ok: true });
}));

// ---------- Admin ----------

function requireAdmin(req, res, next) {
  const token = req.get('x-admin-token');
  if (!(adminTokens.get(token) > Date.now())) {
    adminTokens.delete(token);
    return res.status(401).json({ error: 'admin login required' });
  }
  next();
}

// Constant-time password check; an address is locked for 15 minutes after 5 failed attempts
app.post('/api/admin/login', (req, res) => {
  if (!ADMIN_ENABLED) return res.status(503).json({ error: 'admin disabled: set a strong ADMIN_PASSWORD on the server' });
  const record = failedLogins.get(req.ip);
  if (record && record.until > Date.now()) return res.status(429).json({ error: 'too many attempts, try again later' });

  const given = Buffer.from(typeof req.body.password === 'string' ? req.body.password : '');
  const expected = Buffer.from(ADMIN_PASSWORD);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    const count = (record ? record.count : 0) + 1;
    failedLogins.set(req.ip, { count, until: count >= LOGIN_LIMIT.attempts ? Date.now() + LOGIN_LIMIT.lockMs : 0 });
    return res.status(401).json({ error: 'wrong password' });
  }

  failedLogins.delete(req.ip);
  const token = crypto.randomBytes(32).toString('hex');
  adminTokens.set(token, Date.now() + ADMIN_TOKEN_TTL);
  res.json({ token });
});

app.post('/api/admin/logout', requireAdmin, (req, res) => {
  adminTokens.delete(req.get('x-admin-token'));
  res.json({ ok: true });
});

// Latest answer per participant and track, newest first, with participant and track details
app.get('/api/admin/responses', requireAdmin, route(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 300, 2000);
  const rows = await responses.aggregate([
    { $sort: { updatedAt: -1 } },
    { $limit: limit },
    { $lookup: { from: 'participants', localField: 'participantId', foreignField: '_id', as: 'p' } },
    { $unwind: { path: '$p', preserveNullAndEmptyArrays: true } },
    { $lookup: { from: 'tracks', localField: 'trackId', foreignField: 'trackId', as: 't' } },
    { $unwind: { path: '$t', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: 0,
        responseId: '$_id',
        at: { $ifNull: ['$updatedAt', '$createdAt'] },
        participant: '$p.name',
        email: '$p.email',
        age: '$p.age',
        visualImpairment: '$p.visualImpairment',
        visualImpairmentDetail: '$p.visualImpairmentDetail',
        hearingImpairment: '$p.hearingImpairment',
        hearingImpairmentDetail: '$p.hearingImpairmentDetail',
        colourScreenPassed: '$p.screening.colourVision.passed',
        headphonesPassed: '$p.screening.headphones.passed',
        trackId: 1,
        track: '$t.title',
        hex: 1,
        hue: 1,
        saturation: 1,
        lightness: 1,
        speed: 1,
        shape: 1,
        shapeDetail: 1,
        shapeBandHz: 1,
        shapeAmplitude: 1
      }
    }
  ]).toArray();
  res.json(rows);
}));

// Deletes one answer and that participant's trial history for the same track
app.delete('/api/admin/responses/:id', requireAdmin, route(async (req, res) => {
  const _id = toId(req.params.id);
  const entry = _id && await responses.findOneAndDelete({ _id });
  if (!entry) return res.status(404).json({ error: 'not found' });
  const { deletedCount } = await trials.deleteMany({ participantId: entry.participantId, trackId: entry.trackId });
  res.json({ ok: true, trialsRemoved: deletedCount });
}));

// Runs analyze.py for one participant group, grouping and measure. Python validates the options.
// Nothing is written to disk: the summary and the chart come back in the response.
app.post('/api/admin/analysis', requireAdmin, (req, res) => {
  const { group = 'all', category = 'colour', metric = 'families' } = req.body;
  const args = [path.join(__dirname, '..', 'analysis', 'analyze.py'), '--group', String(group), '--category', String(category), '--metric', String(metric)];
  const options = { env: { ...process.env, MONGO_URL, DB_NAME }, timeout: 300000, maxBuffer: 10 * 1024 * 1024 };
  execFile(PYTHON, args, options, (err, stdout, stderr) => {
    if (err) {
      if (err.code === 2) return res.status(400).json({ error: 'invalid analysis options' }); // argparse rejection
      console.error(stderr || err.message);
      return res.status(500).json({ error: 'analysis failed' });
    }
    try {
      res.json(JSON.parse(stdout));
    } catch {
      res.status(500).json({ error: 'could not read analysis output' });
    }
  });
});

async function start() {
  const client = await MongoClient.connect(MONGO_URL);
  const db = client.db(DB_NAME);
  tracks = db.collection('tracks');
  responses = db.collection('userResponses');
  participants = db.collection('participants');
  trials = db.collection('trials');

  await Promise.all([
    tracks.createIndex({ trackId: 1 }, { unique: true }),
    participants.createIndex({ email: 1 }, { unique: true }),
    responses.createIndex({ participantId: 1, trackId: 1 }, { unique: true }), // one answer per participant and track
    trials.createIndex({ participantId: 1, trackId: 1, savedAt: 1 })
  ]);

  // Keep the tracks collection identical to tracks.json (used by the admin and analysis joins)
  await tracks.deleteMany({ trackId: { $nin: [...TRACK_IDS] } });
  await Promise.all(TRACKS.map((t) => tracks.replaceOne({ trackId: t.trackId }, t, { upsert: true })));

  if (!ADMIN_ENABLED) {
    console.warn('Admin login is disabled: ADMIN_PASSWORD must be 12+ characters with lowercase, uppercase, a digit and a symbol.');
  }
  app.listen(PORT, () => console.log(`ResoPulse running at http://localhost:${PORT}`));
}

start().catch((err) => {
  console.error('Startup failed:', err.message);
  process.exit(1);
});
