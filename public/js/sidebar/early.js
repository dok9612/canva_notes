// Loaded on its own, ahead of everything else, so that the sidebar has its width (or is
// hidden) from the first moment instead of jumping there once the app has started.
try {
  const { width, hidden } = JSON.parse(localStorage.getItem('canvas-notes:sidebar')) || {};
  if (width > 0) document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
  document.documentElement.classList.toggle('sidebar-hidden', hidden === true);
} catch { /* nothing remembered */ }
