(() => {
  const { $ } = RP;
  const token = () => RP.read(sessionStorage, RP.ADMIN_KEY);

  function setStatus(msg) {
    $('status').textContent = msg;
  }

  // Every admin request sends the token; a rejected token sends you back to sign-in
  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Token': token() || '',
        ...(options.headers || {})
      }
    });
    if (res.status === 401) {
      RP.remove(sessionStorage, RP.ADMIN_KEY);
      location.href = 'index.html';
      throw new Error('not signed in');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
    return data;
  }

  // Build a table from text only (participant names are user input, never innerHTML)
  function table(headers, rows) {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    const t = document.createElement('table');
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    headers.forEach((h) => {
      const th = document.createElement('th');
      th.textContent = h;
      hr.append(th);
    });
    thead.append(hr);

    const tbody = document.createElement('tbody');
    rows.forEach((r) => {
      const tr = document.createElement('tr');
      r.forEach((cell) => {
        const td = document.createElement('td');
        if (cell && cell.button) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'small danger';
          btn.textContent = cell.button;
          btn.addEventListener('click', cell.onClick);
          td.append(btn);
        } else if (cell && cell.swatch) {
          const dot = document.createElement('span');
          dot.className = 'swatch-dot';
          dot.style.background = cell.swatch;
          td.append(dot, document.createTextNode(` ${cell.text}`));
        } else {
          td.textContent = cell == null ? '-' : String(cell);
        }
        tr.append(td);
      });
      tbody.append(tr);
    });
    t.append(thead, tbody);
    wrap.append(t);
    return wrap;
  }

  function card(label, value) {
    const d = document.createElement('div');
    d.className = 'card';
    const v = document.createElement('strong');
    v.textContent = value;
    const l = document.createElement('span');
    l.textContent = label;
    d.append(v, l);
    return d;
  }

  const na = (v) => (v == null ? '-' : v);
  const fmtP = (p) => (p == null ? '-' : p < 0.0001 ? '< 0.0001' : p.toFixed(4));

  // Fill a block and its heading (the h3 directly before it). With no rows the block is hidden,
  // unless a placeholder is asked for, which keeps it visible with one "No responses yet" row.
  function fillBlock(containerId, headers, rows, placeholder = false) {
    const container = $(containerId);
    const body = rows.length || !placeholder ? rows : [['No responses yet', ...headers.slice(1).map(() => '-')]];
    container.hidden = !body.length;
    if (container.previousElementSibling) container.previousElementSibling.hidden = !body.length;
    container.replaceChildren(...(body.length ? [table(headers, body)] : []));
  }

  // Participant filter for the responses list (same rules as the Python analysis)
  const NOT_IMPAIRED = [undefined, null, 'none', 'prefer not to say'];
  const GROUP_TESTS = {
    all: () => true,
    visual: (r) => !NOT_IMPAIRED.includes(r.visualImpairment),
    hearing: (r) => !NOT_IMPAIRED.includes(r.hearingImpairment),
    none: (r) => r.visualImpairment === 'none' && r.hearingImpairment === 'none',
    screened: (r) => r.colourScreenPassed === true && r.headphonesPassed === true
  };
  const selectedGroup = () => $('group').value;
  const inGroup = (r) => GROUP_TESTS[selectedGroup()](r);

  // Shape as recorded: type, and where its marker sat (frequency row and loudness) when saved
  const shapeText = (r) => {
    if (!r.shape || r.shape === 'none') return 'None';
    const name = r.shape === 'other' && r.shapeDetail ? `other: ${r.shapeDetail}` : r.shape;
    const where = r.shapeBandHz ? ` at ${r.shapeBandHz} Hz, loudness ${Math.round((r.shapeAmplitude || 0) * 100)}%` : '';
    return `${name}${where}`;
  };

  // Screening outcome: colour screen and headphone check
  const screensText = (r) => {
    if (r.colourScreenPassed == null) return 'not screened';
    const word = (ok) => (ok ? 'passed' : 'failed');
    return `colour ${word(r.colourScreenPassed)}, headphones ${word(r.headphonesPassed)}`;
  };

  // "other" shows the participant's own description
  const impairmentText = (value, detail) => (value === 'other' && detail ? `other: ${detail}` : value);

  let allResponses = [];

  function renderResponses() {
    const rows = allResponses.filter(inGroup);
    $('responsesTable').replaceChildren(table(
      ['When', 'Participant', 'Email', 'Age', 'Visual', 'Hearing', 'Screens', 'Track', 'Colour', 'Hue', 'Sat', 'Light', 'Speed', 'Shape', ''],
      rows.map((r) => [
        r.at ? new Date(r.at).toLocaleString() : '-',
        r.participant, r.email, r.age,
        impairmentText(r.visualImpairment, r.visualImpairmentDetail),
        impairmentText(r.hearingImpairment, r.hearingImpairmentDetail),
        screensText(r),
        r.track || r.trackId,
        { swatch: r.hex, text: r.hex },
        r.hue, r.saturation, r.lightness, r.speed, shapeText(r),
        { button: 'Delete', onClick: () => deleteEntry(r) }
      ])
    ));
  }

  // Remove one entry (and its trial history for that track) after confirmation
  async function deleteEntry(r) {
    const label = `${r.participant} · ${r.track || r.trackId}`;
    if (!confirm(`Delete this entry?\n${label}\nThis also removes that participant's trial history for this track.`)) return;
    try {
      await api(`/api/admin/responses/${encodeURIComponent(r.responseId)}`, { method: 'DELETE' });
      setStatus('Entry deleted.');
      await loadResponses();
    } catch (err) {
      setStatus(`Could not delete: ${err.message}`);
    }
  }

  function renderSummary(s) {
    const t = $('totals');
    t.replaceChildren(
      card('responses', s.totals.responses),
      card('participants', s.totals.participants),
      card('trials (all saves)', s.totals.trials),
      card('tracks with responses', s.totals.tracks_with_responses),
      card('mean hue (circular)', na(s.overall.mean_hue_circular)),
      card('mean lightness', na(s.overall.mean_lightness)),
      card('passed colour screen', `${s.screening.colour_pass} of ${s.screening.screened}`),
      card('passed headphone check', `${s.screening.headphones_pass} of ${s.screening.screened}`)
    );

    // Per track: only tracks that have responses (placeholder row when there are none)
    fillBlock('trackTable',
      ['Track', 'Responses', 'Participants', 'Hue (circ. mean)', 'Mean saturation', 'Mean lightness', 'Mean speed'],
      Object.entries(s.per_track)
        .filter(([, v]) => v.responses > 0)
        .map(([title, v]) => [
          title, v.responses, v.participants, na(v.hue_circular_mean), na(v.mean_saturation), na(v.mean_lightness), na(v.mean_speed)
        ]), true);

    // Re-test: only when a participant has saved a track twice
    const rt = s.retest;
    fillBlock('retestTable', ['Measure', 'Value'], rt.retest_pairs > 0 ? [
      ['Participants with a re-test', rt.participants_with_retest],
      ['Re-test pairs', rt.retest_pairs],
      ['Mean re-test distance (ΔE*uv, CIELUV)', na(rt.mean_distance)],
      ['Consistency threshold (provisional, ΔE*uv)', rt.threshold]
    ] : []);

    // Divergence: only comparisons that could be computed (needs 2+ per group)
    const welchRow = (name, w) => (w ? [w.unreliable ? `${name} (unreliable: values nearly identical)` : name,
      w.difference, w.t, w.df, fmtP(w.p), na(w.hedges_g), w.n_a, w.n_b] : null);
    fillBlock('divergenceTable',
      ['Measure (verified minus control)', 'Difference', 't', 'df', 'p', "Hedges' g", 'n verified', 'n control'],
      [
        welchRow('Lightness, per response', s.divergence.lightness),
        welchRow('Saturation, per response', s.divergence.saturation),
        welchRow('Hue agreement, per track', s.divergence.hue_consensus_per_track)
      ].filter(Boolean));

    // Correlations: only pairs with 4+ answers; p corrected across the four tests (Holm)
    const corr = (name, c) => (c ? [name, c.r, `${c.ci[0]} to ${c.ci[1]}`, fmtP(c.p), fmtP(c.p_holm), c.n] : null);
    fillBlock('correlationTable', ['Pair', 'Pearson r', '95% CI', 'p', 'p (Holm)', 'n'],
      [
        corr('MIDI pitch vs lightness', s.correlations.pitch_vs_lightness),
        corr('MIDI pitch vs saturation', s.correlations.pitch_vs_saturation),
        corr('Velocity (loudness) vs lightness', s.correlations.velocity_vs_lightness),
        corr('Velocity (loudness) vs saturation', s.correlations.velocity_vs_saturation)
      ].filter(Boolean));

    // Hue agreement per track: tracks with 3+ answers, most agreed first
    fillBlock('hueTable', ['Track', 'n', 'Hue agreement (0-1)', 'p', 'p (Holm)'],
      s.hue_uniformity.map((h) => [h.track, h.n, h.agreement, fmtP(h.p), fmtP(h.p_holm)]));

    // Censored mixed models (slider limits modelled), or the reason they could not be fitted
    const models = s.mixed_models;
    const modelRows = models.message
      ? [['All', models.message, '', '', '']]
      : Object.entries(models).flatMap(([outcome, m]) => (m.message
        ? [[outcome, m.message, '', '', '']]
        : [
          ...['midi', 'velocity', 'intercept'].map((term) => {
            const t = m[term];
            return [outcome, term, t.estimate, t.ci ? `${t.ci[0]} to ${t.ci[1]}` : '-', fmtP(t.p)];
          }),
          [outcome, 'interval method', m.ci_method, '-', '-'],
          [outcome, 'participant SD', m.participant_sd, '-', '-'],
          [outcome, 'answers at slider limit', `${m.censored_at_bounds} of ${m.observations}`, '-', '-']
        ]));
    fillBlock('mixedTable', ['Outcome', 'Term', 'Estimate', '95% CI', 'p'], modelRows);

    const notes = $('notes');
    notes.replaceChildren();
    for (const n of s.notes || []) {
      const li = document.createElement('li');
      li.textContent = n;
      notes.append(li);
    }
    notes.hidden = !(s.notes || []).length;
    if (notes.previousElementSibling) notes.previousElementSibling.hidden = notes.hidden;
  }

  // The chart currently shown, for the download buttons
  let currentChart = null;

  // Save a file from the browser only (nothing is written to the project folder)
  function download(filename, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const fileStem = () => `resopulse-${$('group').value}-${$('category').value}-${$('metric').value}`;

  function toCsv(table) {
    const cell = (v) => {
      const text = v == null ? '' : String(v);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return [table.headers, ...table.rows].map((r) => r.map(cell).join(',')).join('\r\n');
  }

  function setDownloads(enabled) {
    $('downloadCsv').disabled = !enabled;
    $('downloadSvg').disabled = !enabled;
  }

  $('downloadCsv').addEventListener('click', () => {
    if (!currentChart || !currentChart.table) return;
    download(`${fileStem()}.csv`, `\ufeff${toCsv(currentChart.table)}`, 'text/csv;charset=utf-8');
  });
  $('downloadSvg').addEventListener('click', () => {
    if (!currentChart || !currentChart.svg) return;
    download(`${fileStem()}.svg`, currentChart.svg, 'image/svg+xml');
  });

  // One chart at a time, drawn from the SVG the server returns (kept in memory, never saved)
  function renderChart(chart) {
    const box = $('chart');
    box.replaceChildren();
    currentChart = chart && chart.svg ? chart : null;
    setDownloads(Boolean(currentChart));
    if (!chart || !chart.svg) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = (chart && chart.message) || 'No responses for this filter yet.';
      box.append(p);
      return;
    }
    const fig = document.createElement('figure');
    const img = document.createElement('img');
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(chart.svg)))}`;
    img.alt = chart.title;
    const cap = document.createElement('figcaption');
    cap.textContent = chart.title;
    fig.append(img, cap);
    box.append(fig);
  }

  const resultsShown = () => !document.querySelector('.results').hidden;

  async function runAnalysis() {
    $('runAnalysis').disabled = true;
    setStatus('Running Python analysis...');
    try {
      const data = await api('/api/admin/analysis', {
        method: 'POST',
        body: JSON.stringify({
          group: selectedGroup(),
          category: $('category').value,
          metric: $('metric').value
        })
      });
      document.querySelectorAll('.results').forEach((el) => (el.hidden = false));
      renderSummary(data.summary);
      renderChart(data.chart);
      setStatus(`Analysis done for ${data.summary.filter.label}, at ${new Date(data.summary.generated_at).toLocaleString()}.`);
    } catch (err) {
      setStatus(`Analysis failed: ${err.message}`);
    } finally {
      $('runAnalysis').disabled = false;
    }
  }

  async function loadResponses() {
    try {
      allResponses = await api('/api/admin/responses?limit=2000');
      renderResponses();
    } catch (err) {
      setStatus(`Could not load responses: ${err.message}`);
    }
  }

  $('runAnalysis').addEventListener('click', runAnalysis);
  $('refreshResponses').addEventListener('click', loadResponses);
  // Changing the filter or the chart choice re-runs the analysis if results are showing
  const refresh = () => { if (resultsShown()) runAnalysis(); };
  $('group').addEventListener('change', () => { renderResponses(); refresh(); });
  $('category').addEventListener('change', refresh);
  $('metric').addEventListener('change', refresh);
  $('logout').addEventListener('click', async () => {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch { /* token may already be gone */ }
    RP.remove(sessionStorage, RP.ADMIN_KEY);
    location.href = 'index.html';
  });

  if (!token()) {
    location.href = 'index.html';
    return;
  }
  loadResponses();
})();
