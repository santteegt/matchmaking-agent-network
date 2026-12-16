// Theme bootstrap: loaded without `defer` in <head> so the saved choice applies before first paint.
// "light" and "dark" set data-theme on <html>; "system" (the default) removes it so the stylesheet
// follows prefers-color-scheme. The switcher in app.js writes the same localStorage key.
(function () {
  'use strict';
  try {
    var choice = localStorage.getItem('mm-theme');
    if (choice === 'light' || choice === 'dark') {
      document.documentElement.setAttribute('data-theme', choice);
    }
  } catch (e) {
    /* storage blocked: follow the system setting */
  }
})();
