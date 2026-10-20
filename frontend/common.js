// Shared by every page: element lookup, storage that survives blocked storage, device details for logging
const RP = {
  $: (id) => document.getElementById(id),
  PARTICIPANT_KEY: 'resopulse.participantId',
  ADMIN_KEY: 'resopulse.adminToken',

  read(store, key) {
    try { return store.getItem(key); } catch { return null; }
  },
  write(store, key, value) {
    try { store.setItem(key, value); } catch { /* storage blocked */ }
  },
  remove(store, key) {
    try { store.removeItem(key); } catch { /* storage blocked */ }
  },

  // Recorded with the screening and with every answer, so display and audio differences can be checked later
  deviceInfo(sampleRate) {
    const gamut = ['rec2020', 'p3', 'srgb'].find((g) => window.matchMedia(`(color-gamut: ${g})`).matches) || null;
    return {
      userAgent: navigator.userAgent,
      screen: `${screen.width}x${screen.height}`,
      pixelRatio: window.devicePixelRatio,
      colorDepth: screen.colorDepth,
      gamut,
      sampleRate: sampleRate || null
    };
  }
};
