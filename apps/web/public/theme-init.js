// Applies the stored theme before first paint (no flash). External file: CSP forbids inline scripts.
try {
  var p = localStorage.getItem('sep.theme') || 'system';
  var dark = p === 'dark' || (p === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
} catch (e) {
  /* storage unavailable */
}
