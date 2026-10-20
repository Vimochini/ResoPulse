(() => {
  const { $ } = RP;
  // Must match SCREENING in server.js
  const HEADPHONE_TRIALS = 6;
  const COLOUR_PLATES = 5; // test plates, after one control plate

  const participantId = RP.read(localStorage, RP.PARTICIPANT_KEY);
  let audioCtx = null;
  const audio = () => audioCtx || (audioCtx = new (window.AudioContext || window.webkitAudioContext)());

  const STEPS = ['stepVolume', 'stepHeadphones', 'stepColour', 'stepDone'];
  const show = (id) => STEPS.forEach((s) => { $(s).hidden = s !== id; });

  function shuffle(items) {
    const a = [...items];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- 1. Volume: two seconds of white noise at a fixed, moderate level ----------
  $('playNoise').addEventListener('click', () => {
    const ac = audio();
    const buffer = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.1;
    const src = ac.createBufferSource();
    src.buffer = buffer;
    src.connect(ac.destination);
    src.start();
    $('volumeNext').disabled = false;
  });

  $('volumeNext').addEventListener('click', () => {
    show('stepHeadphones');
    nextTrial();
  });

  // ---------- 2. Headphone check (Woods, Siegel, Traer & McDermott, 2017) ----------
  // Three 200 Hz tones: a standard, a target 6 dB quieter (the right answer), and a foil at full level
  // played in antiphase between the ears. Over loudspeakers the foil partly cancels and sounds quietest;
  // over headphones it does not, so only headphone listeners reliably pick the target.
  // 200 Hz, -6 dB target and the antiphase foil follow the paper; tone length, ramps and gaps are our choice
  const TONE = { freq: 200, seconds: 1, ramp: 0.1, gap: 0.5, amp: 0.1 };
  let trial = 0;
  let headphonesCorrect = 0;
  let answerIndex = -1;

  function toneBuffer(ac, gain, antiphase) {
    const n = Math.round(ac.sampleRate * TONE.seconds);
    const rampN = Math.round(ac.sampleRate * TONE.ramp);
    const buffer = ac.createBuffer(2, n, ac.sampleRate);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    for (let i = 0; i < n; i++) {
      const edge = Math.min(1, i / rampN, (n - 1 - i) / rampN);
      const envelope = 0.5 - 0.5 * Math.cos(Math.PI * edge); // raised-cosine on and off ramps
      const s = TONE.amp * gain * envelope * Math.sin((2 * Math.PI * TONE.freq * i) / ac.sampleRate);
      left[i] = s;
      right[i] = antiphase ? -s : s;
    }
    return buffer;
  }

  const setChoices = (enabled) => document.querySelectorAll('[data-choice]').forEach((b) => { b.disabled = !enabled; });

  function nextTrial() {
    trial += 1;
    $('trialLabel').textContent = `Set ${trial} of ${HEADPHONE_TRIALS}`;
    $('playTones').disabled = false;
    setChoices(false);
  }

  $('playTones').addEventListener('click', () => {
    const ac = audio();
    const order = shuffle(['standard', 'target', 'foil']);
    answerIndex = order.indexOf('target');
    let at = ac.currentTime + 0.1;
    for (const kind of order) {
      const src = ac.createBufferSource();
      src.buffer = toneBuffer(ac, kind === 'target' ? 10 ** (-6 / 20) : 1, kind === 'foil');
      src.connect(ac.destination);
      src.start(at);
      at += TONE.seconds + TONE.gap;
    }
    $('playTones').disabled = true;
    setTimeout(() => setChoices(true), (at - ac.currentTime) * 1000);
  });

  document.querySelectorAll('[data-choice]').forEach((button) => button.addEventListener('click', () => {
    if (Number(button.dataset.choice) === answerIndex) headphonesCorrect += 1;
    if (trial < HEADPHONE_TRIALS) {
      nextTrial();
    } else {
      show('stepColour');
      nextPlate();
    }
  }));

  // ---------- 3. Colour screen (a screen, not a diagnosis) ----------
  // Plate 1 is a control: the digit differs from the background in lightness, so everyone can read it.
  // Test plates hide the digit with red-orange dots on yellow-green dots of the same lightness, which is
  // hard to read with a red-green colour vision deficiency.
  const plate = $('plate');
  const pctx = plate.getContext('2d');
  let plateNumber = 0;
  let digit = 0;
  let colourCorrect = 0;
  let controlCorrect = false;

  function drawPlate(control) {
    const size = plate.width;
    const c = size / 2;
    digit = 1 + Math.floor(Math.random() * 9);

    const mask = document.createElement('canvas');
    mask.width = mask.height = size;
    const m = mask.getContext('2d');
    m.font = `bold ${size * 0.6}px system-ui, sans-serif`;
    m.textAlign = 'center';
    m.textBaseline = 'middle';
    m.fillText(String(digit), c, c + size * 0.03);
    const pixels = m.getImageData(0, 0, size, size).data;
    const inDigit = (x, y) => pixels[(Math.floor(y) * size + Math.floor(x)) * 4 + 3] > 128;

    pctx.clearRect(0, 0, size, size);
    pctx.fillStyle = 'hsl(40 20% 92%)';
    pctx.beginPath();
    pctx.arc(c, c, c, 0, 2 * Math.PI);
    pctx.fill();
    for (let i = 0; i < 1400; i++) {
      const angle = Math.random() * 2 * Math.PI;
      const dist = Math.sqrt(Math.random()) * (c - 10);
      const x = c + dist * Math.cos(angle);
      const y = c + dist * Math.sin(angle);
      const lightness = [45, 52, 59][Math.floor(Math.random() * 3)]; // same spread for figure and ground
      const figure = inDigit(x, y);
      if (control) {
        pctx.fillStyle = figure ? 'hsl(220 30% 28%)' : `hsl(40 30% ${68 + Math.random() * 12}%)`;
      } else {
        pctx.fillStyle = figure
          ? `hsl(${10 + Math.random() * 15} 65% ${lightness}%)`
          : `hsl(${75 + Math.random() * 20} 45% ${lightness}%)`;
      }
      pctx.beginPath();
      pctx.arc(x, y, 3 + Math.random() * 5, 0, 2 * Math.PI);
      pctx.fill();
    }
  }

  function nextPlate() {
    plateNumber += 1;
    $('plateLabel').textContent = `Circle ${plateNumber} of ${COLOUR_PLATES + 1}`;
    $('plateAnswer').value = '';
    drawPlate(plateNumber === 1);
    $('plateAnswer').focus();
  }

  function answerPlate(value) {
    const right = value === digit;
    if (plateNumber === 1) controlCorrect = right;
    else if (right) colourCorrect += 1;
    if (plateNumber <= COLOUR_PLATES) nextPlate();
    else finish();
  }

  $('plateForm').addEventListener('submit', (e) => {
    e.preventDefault();
    answerPlate(Number($('plateAnswer').value));
  });
  $('plateUnsure').addEventListener('click', () => answerPlate(null));

  // ---------- Save once, then go to the player ----------
  async function finish() {
    show('stepDone');
    $('doneStatus').textContent = 'Saving...';
    try {
      const res = await fetch(`/api/participants/${encodeURIComponent(participantId)}/screening`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          volumeSet: true,
          headphonesCorrect,
          colourCorrect,
          colourControlCorrect: controlCorrect,
          device: RP.deviceInfo(audioCtx && audioCtx.sampleRate)
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 409) throw new Error(data.error || 'could not save');
      $('doneStatus').textContent = 'Thank you. You can start listening now.';
      $('startListening').hidden = false;
    } catch (err) {
      $('doneStatus').textContent = `Error: ${err.message}`;
    }
  }

  $('startListening').addEventListener('click', () => { location.href = 'player.html'; });

  // Only signed-in participants who have not been screened yet stay on this page
  async function init() {
    if (!participantId) {
      location.href = 'index.html';
      return;
    }
    try {
      const res = await fetch(`/api/participants/${encodeURIComponent(participantId)}`);
      if (!res.ok) throw new Error('not signed in');
      if ((await res.json()).screened) location.href = 'player.html';
    } catch {
      RP.remove(localStorage, RP.PARTICIPANT_KEY);
      location.href = 'index.html';
    }
  }

  init();
})();
