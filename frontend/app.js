(() => {
  const { $ } = RP;

  const canvas = $('canvas');
  const ctx = canvas.getContext('2d');
  const player = $('player');
  const shapeSel = $('shape');
  const shapeOther = $('shapeOther');
  const sliders = {
    hue: $('hue'),
    saturation: $('saturation'),
    lightness: $('lightness'),
    speed: $('speed')
  };

  // Layout (canvas is 960x540)
  const W = canvas.width;
  const H = canvas.height;
  const PAD = 84;             // left margin for Hz labels
  const PW = W - PAD - 16;    // plot width
  const BANDS = 12;
  const PAT_ROW = 26;         // px per frequency row, rows stack from top
  const PAT_H = BANDS * PAT_ROW;
  const BAR_TOP = PAT_H + 28;
  const BAR_H = 110;
  const LABEL_Y = BAR_TOP + BAR_H + 22;

  // Frequency bands for the per-frequency patterns (log spaced)
  const BAND_MIN = 60;
  const BAND_MAX = 12000;
  const BAND_Q = 3;
  const BAND_FFT = 2048;      // ~46 ms window: enough cycles to see each band's shape
  const PAT_SCALE = 6;        // fixed display gain, same for every band

  // Spectrum curve
  const FMIN = 30;
  const FMAX = 16000;
  const FFT_SIZE = 4096;      // ~10.8 Hz per bin at 44.1 kHz
  const DB_MIN = -90;
  const DB_MAX = -20;
  const TICKS = [50, 100, 200, 500, 1000, 2000, 5000, 10000];

  const bandFreqs = Array.from({ length: BANDS }, (_, i) =>
    BAND_MIN * Math.pow(BAND_MAX / BAND_MIN, i / (BANDS - 1))
  );

  const state = {
    tracks: [],
    trackId: null,
    participantId: null,
    hex: '#000000',
    bass: 0,
    treble: 0,
    level: 0,
    pitch: null,  // fundamental frequency (Hz), null when unclear
    marker: null  // loudest shape marker in the current frame
  };

  let audioCtx = null;
  let analyser = null;
  let freqFloat = null;   // raw dB per bin
  let mag = null;         // normalized 0-1 per bin
  let binHz = 1;
  let bandAnalysers = [];
  let bandData = [];

  const forgetParticipant = () => RP.remove(localStorage, RP.PARTICIPANT_KEY);

  function setStatus(msg) {
    $('status').textContent = msg;
  }

  // Web Audio graph:
  //   source -> destination          (sound you hear, unchanged)
  //   source -> analyser             (spectrum curve and pitch)
  //   source -> bandpass_i -> analyser_i   (one per frequency band)
  // Analysers are routed into a muted gain so they stay part of the rendered graph.
  // Must run inside a user gesture (click), so it is called from selectTrack.
  function ensureAudio() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    const source = audioCtx.createMediaElementSource(player);
    source.connect(audioCtx.destination);

    const mute = audioCtx.createGain();
    mute.gain.value = 0;
    mute.connect(audioCtx.destination);

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    analyser.smoothingTimeConstant = 0.5;
    freqFloat = new Float32Array(analyser.frequencyBinCount);
    mag = new Float32Array(analyser.frequencyBinCount);
    binHz = audioCtx.sampleRate / analyser.fftSize;
    source.connect(analyser);
    analyser.connect(mute);

    bandAnalysers = bandFreqs.map((f) => {
      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f;
      bp.Q.value = BAND_Q;
      const an = audioCtx.createAnalyser();
      an.fftSize = BAND_FFT;
      source.connect(bp);
      bp.connect(an);
      an.connect(mute);
      return an;
    });
    bandData = bandAnalysers.map(() => new Float32Array(BAND_FFT));
  }

  // Fraction 0-1 across the log frequency axis -> Hz
  function freqAt(frac) {
    return FMIN * Math.pow(FMAX / FMIN, frac);
  }

  // Normalized magnitude (0-1) of the bin nearest to Hz f
  function magAt(f) {
    if (!mag) return 0;
    const i = Math.round(f / binHz);
    return i < mag.length ? mag[i] : 0;
  }

  // Real dB per bin -> 0-1, plus smoothed bass / treble / level for saving
  function readAudio() {
    if (!analyser) return;
    // Paused: clear the spectrum at once so nothing lingers after the sound stops
    if (player.paused) {
      mag.fill(0);
      return;
    }
    analyser.getFloatFrequencyData(freqFloat);

    const n = mag.length;
    for (let i = 0; i < n; i++) {
      const t = (freqFloat[i] - DB_MIN) / (DB_MAX - DB_MIN);
      mag[i] = t < 0 ? 0 : t > 1 ? 1 : t;
    }

    const bassEnd = Math.min(n, Math.floor(250 / binHz));
    const trebleStart = Math.min(n, Math.ceil(4000 / binHz));
    let bassSum = 0;
    let trebleSum = 0;
    let allSum = 0;
    for (let i = 0; i < n; i++) {
      allSum += mag[i];
      if (i < bassEnd) bassSum += mag[i];
      else if (i >= trebleStart) trebleSum += mag[i];
    }

    const k = 0.05;
    state.bass += (bassSum / bassEnd - state.bass) * k;
    state.treble += (trebleSum / (n - trebleStart) - state.treble) * k;
    state.level += (allSum / n - state.level) * k;
  }

  // Strongest spectral component in the audible range, in Hz.
  // A parabola through the peak and its two neighbours gives sub-bin precision.
  function peakHz() {
    if (!mag || player.paused) return null;
    const lo = Math.ceil(FMIN / binHz);
    const hi = Math.min(mag.length - 2, Math.floor(FMAX / binHz));
    let best = 0;
    let idx = 0;
    for (let i = lo; i <= hi; i++) {
      if (mag[i] > best) {
        best = mag[i];
        idx = i;
      }
    }
    if (best <= 0) return null;
    const a = freqFloat[idx - 1];
    const b = freqFloat[idx];
    const c = freqFloat[idx + 1];
    const den = a - 2 * b + c;
    let d = den && isFinite(den) && isFinite(a) && isFinite(c) ? 0.5 * (a - c) / den : 0;
    d = Math.max(-0.5, Math.min(0.5, d));
    return (idx + d) * binHz;
  }

  // Fundamental frequency from the waveform period (YIN-style). Returns null when no clear period.
  function yinPitch(x, sr) {
    const n = x.length;
    const lo = Math.max(2, Math.floor(sr / 5000)); // highest pitch searched: 5 kHz (NSynth reaches ~4 kHz)
    const hi = Math.min(Math.floor(sr / 30), n >> 1);
    const win = n - hi;
    const diff = new Float32Array(hi + 1);
    for (let tau = 1; tau <= hi; tau++) {
      let sum = 0;
      for (let i = 0; i < win; i++) {
        const d = x[i] - x[i + tau];
        sum += d * d;
      }
      diff[tau] = sum;
    }
    const cmnd = new Float32Array(hi + 1);
    cmnd[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= hi; tau++) {
      running += diff[tau];
      cmnd[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
    }
    let tau = -1;
    for (let t = lo; t < hi; t++) {
      if (cmnd[t] < 0.1 && cmnd[t] <= cmnd[t + 1]) {
        tau = t;
        break;
      }
    }
    if (tau < 0) return null;
    const a = cmnd[tau - 1];
    const b = cmnd[tau];
    const c = cmnd[tau + 1];
    const den = a - 2 * b + c;
    const d = den ? 0.5 * (a - c) / den : 0;
    return sr / (tau + d);
  }

  // Pitch is the median of recent clear readings; "unclear" when too few are clear
  const pitchHistory = [];
  let pitchTick = 0;
  let timeData = null;

  function updatePitch() {
    if (!analyser || player.paused) {
      pitchHistory.length = 0;
      state.pitch = null;
      return;
    }
    pitchTick += 1;
    if (pitchTick % 4 !== 0) return; // about 15 readings a second is enough
    if (!timeData) timeData = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(timeData);
    pitchHistory.push(yinPitch(timeData, audioCtx.sampleRate));
    if (pitchHistory.length > 9) pitchHistory.shift();
    const valid = pitchHistory.filter((v) => v !== null).sort((x, y) => x - y);
    state.pitch = valid.length >= 5 ? valid[Math.floor(valid.length / 2)] : null;
  }

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  // Nearest equal-tempered note and the offset in cents (A4 = 440 Hz)
  function describePitch(hz) {
    const midi = 69 + 12 * Math.log2(hz / 440);
    const nearest = Math.round(midi);
    const cents = Math.round((midi - nearest) * 100);
    const name = NOTE_NAMES[((nearest % 12) + 12) % 12] + (Math.floor(nearest / 12) - 1);
    return `${name} ${cents >= 0 ? '+' : ''}${cents}¢`;
  }

  // Hz label: "120 Hz", "1.5 kHz", "12 kHz"
  function fmtHz(f) {
    return f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)} kHz` : `${Math.round(f)} Hz`;
  }

  // Dark glass tint, redrawn each frame so nothing trails
  function drawBackground() {
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(13, 11, 24, 0.55)';
    ctx.fillRect(0, 0, W, H);
  }

  // Chromesthesia shape marker, drawn at a band's loudest point ("other" is drawn as a circle)
  function drawMarker(type, x, y, r) {
    ctx.beginPath();
    if (type === 'square') {
      ctx.rect(x - r, y - r, 2 * r, 2 * r);
    } else if (type === 'triangle') {
      for (let i = 0; i < 3; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / 3;
        const px = x + r * Math.cos(a);
        const py = y + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else if (type === 'star') {
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 ? r * 0.45 : r;
        const px = x + rr * Math.cos(a);
        const py = y + rr * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  // One row per frequency band: the band's real waveform, drawn over time.
  // A 200 Hz band shows its 200 Hz cycles; silence shows a flat line.
  function drawPatterns(color) {
    ctx.font = '12px system-ui, sans-serif';
    state.marker = null;
    for (let i = 0; i < BANDS; i++) {
      const mid = i * PAT_ROW + PAT_ROW / 2;
      const half = PAT_ROW / 2 - 2;

      ctx.strokeStyle = 'rgba(200, 190, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD, mid);
      ctx.lineTo(PAD + PW, mid);
      ctx.stroke();

      ctx.fillStyle = '#f1edff';
      ctx.textAlign = 'right';
      ctx.fillText(fmtHz(bandFreqs[i]), PAD - 8, mid + 4);

      if (!bandAnalysers.length) continue;
      const data = bandData[i];
      if (player.paused) data.fill(0);
      else bandAnalysers[i].getFloatTimeDomainData(data);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let peakX = 0;
      let peakV = 0;
      for (let x = 0; x < PW; x++) {
        const s = data[Math.floor((x * data.length) / PW)];
        const v = Math.max(-1, Math.min(1, s * PAT_SCALE));
        if (Math.abs(v) > Math.abs(peakV)) {
          peakV = v;
          peakX = x;
        }
        const y = mid - v * half;
        if (x === 0) ctx.moveTo(PAD + x, y);
        else ctx.lineTo(PAD + x, y);
      }
      ctx.stroke();

      // Chromesthesia shape at the loudest point of this band (only when a shape is chosen)
      if (shapeSel.value !== 'none' && Math.abs(peakV) > 0.02) {
        ctx.fillStyle = color;
        drawMarker(shapeSel.value, PAD + peakX, mid - peakV * half, 3 + 7 * Math.abs(peakV));
        if (!state.marker || Math.abs(peakV) > state.marker.amplitude) {
          state.marker = { hz: bandFreqs[i], amplitude: Math.abs(peakV) };
        }
      }
    }
  }

  // Live spectrum as a smooth frequency curve over the log axis
  function drawSpectrumCurve(color) {
    const base = BAR_TOP + BAR_H;
    const curve = () => {
      ctx.beginPath();
      ctx.moveTo(PAD, base);
      for (let x = 0; x <= PW; x += 2) {
        const t = magAt(freqAt(x / PW));
        ctx.lineTo(PAD + x, base - t * BAR_H);
      }
      ctx.lineTo(PAD + PW, base);
      ctx.closePath();
    };

    // Solid fill in the exact same color as the outline, so the shade reads the same everywhere
    curve();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.fill();

    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    curve();
    ctx.stroke();

    ctx.fillStyle = 'rgba(200, 190, 255, 0.3)';
    ctx.fillRect(PAD, base, PW, 1);
  }

  // Bottom axis labels for the spectrum curve
  function drawAxis() {
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillStyle = '#f1edff';
    ctx.textAlign = 'center';
    for (const f of TICKS) {
      const x = PAD + (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * PW;
      ctx.fillText(fmtHz(f), x, LABEL_Y);
    }
    ctx.textAlign = 'left';
    ctx.fillText('Spectrum, Hz (log scale)', PAD, LABEL_Y + 18);
  }

  function render() {
    readAudio();
    updatePitch();

    const hue = Number(sliders.hue.value);
    const sat = Number(sliders.saturation.value);
    const lig = Number(sliders.lightness.value);
    const speed = Number(sliders.speed.value);
    const color = `hsl(${hue} ${sat}% ${lig}%)`;

    drawBackground();
    drawPatterns(color);
    drawSpectrumCurve(color);
    drawAxis();

    const pk = peakHz();
    const pitchText = state.pitch
      ? `${state.pitch.toFixed(1)} Hz (${describePitch(state.pitch)})`
      : 'unclear';
    const peakText = pk === null ? '--' : `${pk.toFixed(1)} Hz`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f1edff';
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.fillText(`Pitch ${pitchText}   ·   Strongest component ${peakText}`, W / 2, H - 30);
    ctx.fillText(
      `H ${hue}°  S ${sat}%  L ${lig}%   ·   Speed ${speed}   ·   ${state.hex}`,
      W / 2,
      H - 10
    );

    // No audio yet: say why the canvas is empty
    if (!state.trackId || player.error) {
      ctx.fillStyle = '#f1edff';
      ctx.font = '600 18px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Pick a track to see its frequency patterns.', W / 2, PAT_H / 2);
    }

    requestAnimationFrame(render);
  }

  // HSL to hex, standard conversion
  function hslToHex(h, s, l) {
    const sat = s / 100;
    const lig = l / 100;
    const a = sat * Math.min(lig, 1 - lig);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const c = lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(255 * c).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
  }

  function updateReadouts() {
    $('hueOut').textContent = sliders.hue.value;
    $('saturationOut').textContent = sliders.saturation.value;
    $('lightnessOut').textContent = sliders.lightness.value;
    $('speedOut').textContent = sliders.speed.value;

    state.hex = hslToHex(Number(sliders.hue.value), Number(sliders.saturation.value), Number(sliders.lightness.value));
    $('hex').textContent = state.hex;
    $('swatch').style.background = state.hex;
  }

  function selectTrack(t) {
    state.trackId = t.trackId;
    document.querySelectorAll('#playlist li').forEach((li) => {
      li.classList.toggle('active', li.dataset.id === t.trackId);
    });
    $('nowPlaying').textContent = t.title;
    $('save').disabled = false;
    setStatus('');

    ensureAudio();
    player.src = `/audio/${encodeURIComponent(t.file)}`;
    player.play().catch(() => {});
  }

  const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // Sidebar: one collapsible group per family, tracks inside
  function renderPlaylist() {
    const list = $('playlist');
    list.innerHTML = '';

    const groups = new Map();
    for (const t of state.tracks) {
      if (!groups.has(t.family)) groups.set(t.family, []);
      groups.get(t.family).push(t);
    }

    for (const [family, items] of groups) {
      const details = document.createElement('details');
      details.className = 'family';
      details.open = true;
      details.dataset.total = items.length;

      const summary = document.createElement('summary');
      const name = document.createElement('span');
      name.textContent = capitalize(family);
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = items.length;
      summary.append(name, count);

      const ul = document.createElement('ul');
      for (const t of items) {
        const li = document.createElement('li');
        li.dataset.id = t.trackId;
        li.dataset.search = `${t.title} ${t.family} ${t.pitch} ${t.volume}`.toLowerCase();

        const title = document.createElement('strong');
        title.textContent = t.title;
        const meta = document.createElement('span');
        meta.textContent = `${t.pitch} pitch · ${t.volume}`;

        li.append(title, meta);
        li.addEventListener('click', () => selectTrack(t));
        ul.append(li);
      }

      details.append(summary, ul);
      list.append(details);
    }
  }

  // Search filters tracks; families with no matches hide, matching ones open
  function filterPlaylist(text) {
    const query = text.trim().toLowerCase();
    document.querySelectorAll('#playlist details.family').forEach((d) => {
      let visible = 0;
      d.querySelectorAll('li').forEach((li) => {
        const show = !query || li.dataset.search.includes(query);
        li.hidden = !show;
        if (show) visible++;
      });
      d.hidden = visible === 0;
      if (query) d.open = true;
      d.querySelector('.count').textContent = query ? `${visible} of ${d.dataset.total}` : d.dataset.total;
    });
  }

  async function loadTracks() {
    const res = await fetch('/api/tracks');
    if (!res.ok) throw new Error('tracks unavailable');
    state.tracks = await res.json();
    renderPlaylist();
  }

  async function saveHarmony() {
    if (!state.trackId) return setStatus('Pick a track first.');

    const body = {
      trackId: state.trackId,
      participantId: state.participantId,
      hue: Number(sliders.hue.value),
      saturation: Number(sliders.saturation.value),
      lightness: Number(sliders.lightness.value),
      speed: Number(sliders.speed.value),
      shape: shapeSel.value,
      shapeDetail: shapeSel.value === 'other' ? shapeOther.value.trim() : null,
      shapeBandHz: state.marker ? state.marker.hz : null,
      shapeAmplitude: state.marker ? state.marker.amplitude : null,
      hex: state.hex,
      lightnessMin: Number(sliders.lightness.min),
      lightnessMax: Number(sliders.lightness.max),
      bass: state.bass,
      treble: state.treble,
      level: state.level,
      device: RP.deviceInfo(audioCtx && audioCtx.sampleRate)
    };

    $('save').disabled = true;
    setStatus('Saving...');
    try {
      const res = await fetch('/api/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'save failed');
      setStatus('Harmony saved.');
    } catch (err) {
      setStatus(`Error: ${err.message}`);
    } finally {
      $('save').disabled = false;
    }
  }

  player.addEventListener('error', () => {
    if (state.trackId) setStatus('Audio failed to load. Check that the file exists in audio/.');
  });

  Object.values(sliders).forEach((el) => el.addEventListener('input', updateReadouts));
  $('save').addEventListener('click', saveHarmony);
  $('search').addEventListener('input', (e) => filterPlaylist(e.target.value));

  // "Other" asks for a description; the box is required only while it is chosen
  function syncShapeOther() {
    const show = shapeSel.value === 'other' && !shapeSel.disabled;
    shapeOther.hidden = !show;
    shapeOther.required = show;
    if (!show) shapeOther.value = '';
  }
  shapeSel.addEventListener('change', syncShapeOther);

  // Shape is for participants who experience chromesthesia; everyone else stays on "None" (locked)
  function applyShapePermission(chromesthesia) {
    const allowed = chromesthesia === 'yes';
    if (!allowed) shapeSel.value = 'none';
    shapeSel.disabled = !allowed;
    [...shapeSel.options].forEach((o) => { o.disabled = !allowed && o.value !== 'none'; });
    shapeSel.title = allowed ? '' : 'Shapes are available to participants who experience chromesthesia';
    syncShapeOther();
  }

  // Only signed-in, screened participants can use the player
  async function init() {
    const id = RP.read(localStorage, RP.PARTICIPANT_KEY);
    if (!id) {
      location.href = 'index.html';
      return;
    }
    try {
      const res = await fetch(`/api/participants/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error('not signed in');
      const me = await res.json();
      if (!me.screened) {
        location.href = 'screening.html';
        return;
      }
      state.participantId = me.id;
      $('whoami').textContent = `Signed in as ${me.name}`;
      applyShapePermission(me.chromesthesia);
    } catch {
      forgetParticipant();
      location.href = 'index.html';
      return;
    }
    updateReadouts();
    loadTracks().catch(() => setStatus('Could not reach server.'));
  }

  $('logout').addEventListener('click', () => {
    forgetParticipant();
    location.href = 'index.html';
  });

  init();
  requestAnimationFrame(render);
})();
