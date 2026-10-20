(() => {
  const { $ } = RP;

  const sections = {
    choose: $('choose'),
    participant: $('participantSection'),
    admin: $('adminSection')
  };

  function show(name) {
    Object.entries(sections).forEach(([key, el]) => (el.hidden = key !== name));
  }

  function setStatus(id, msg) {
    $(id).textContent = msg;
  }

  // Unscreened participants go to the screening first, everyone else to the player
  const pageFor = (participant) => (participant.screened ? 'player.html' : 'screening.html');

  function enter(participant) {
    RP.write(localStorage, RP.PARTICIPANT_KEY, participant.id);
    location.href = pageFor(participant);
  }

  // Returning visitor: skip sign-in if the stored participant still exists
  async function autoEnter() {
    const id = RP.read(localStorage, RP.PARTICIPANT_KEY);
    if (!id) return;
    try {
      const res = await fetch(`/api/participants/${encodeURIComponent(id)}`);
      if (res.ok) location.href = pageFor(await res.json());
      else RP.remove(localStorage, RP.PARTICIPANT_KEY);
    } catch { /* server down: stay on the login page */ }
  }

  $('chooseParticipant').addEventListener('click', () => show('participant'));
  $('chooseAdmin').addEventListener('click', () => show('admin'));
  // Back returns to the choice and resets the participant steps
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => {
    show('choose');
    $('emailForm').hidden = false;
    $('registerForm').hidden = true;
    setStatus('pStatus', '');
    setStatus('aStatus', '');
  }));

  // Step 1: email. Known email goes straight in; unknown shows the registration form.
  $('emailForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('emailInput').value.trim();
    setStatus('pStatus', 'Checking...');
    try {
      const res = await fetch('/api/participants/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setStatus('pStatus', data.error || 'Could not check email.');
      if (data.registered) return enter(data);
      $('regEmail').value = email;
      $('emailForm').hidden = true;
      $('registerForm').hidden = false;
      setStatus('pStatus', 'New email. Please complete the form.');
    } catch {
      setStatus('pStatus', 'Could not reach the server.');
    }
  });

  // "Other" opens a description box; it is required only while shown
  function syncOther(selectId, inputId) {
    const show = $(selectId).value === 'other';
    $(inputId).hidden = !show;
    $(inputId).required = show;
    if (!show) $(inputId).value = '';
  }
  $('regVisual').addEventListener('change', () => syncOther('regVisual', 'regVisualOther'));
  $('regHearing').addEventListener('change', () => syncOther('regHearing', 'regHearingOther'));

  // Step 2: registration with consent
  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!$('regConsent').checked) return setStatus('pStatus', 'You must accept the agreement to continue.');

    const body = {
      name: $('regName').value.trim(),
      age: Number($('regAge').value),
      email: $('regEmail').value.trim(),
      visualImpairment: $('regVisual').value,
      hearingImpairment: $('regHearing').value,
      visualImpairmentDetail: $('regVisualOther').value.trim(),
      hearingImpairmentDetail: $('regHearingOther').value.trim(),
      phenotype: $('regPhenotype').value,
      musicalTraining: $('regMusic').value,
      absolutePitch: $('regPitch').value,
      chromesthesia: $('regChromesthesia').value,
      consent: true
    };

    setStatus('pStatus', 'Saving...');
    try {
      const res = await fetch('/api/participants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setStatus('pStatus', data.error || 'Could not register.');
      enter(data);
    } catch {
      setStatus('pStatus', 'Could not reach the server.');
    }
  });

  $('adminForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setStatus('aStatus', 'Checking...');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: $('adminPassword').value })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setStatus('aStatus', data.error || 'Login failed.');
      RP.write(sessionStorage, RP.ADMIN_KEY, data.token);
      location.href = 'analysis.html';
    } catch {
      setStatus('aStatus', 'Could not reach the server.');
    }
  });

  autoEnter();
})();
