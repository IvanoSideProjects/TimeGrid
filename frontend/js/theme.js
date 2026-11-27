// Display preferences of THIS browser (not of the account): theme, text size, hour format.
// Loaded as a plain script in <head>, before the page is drawn, so a dark page never flashes white.
//   theme     'auto' (follows the device) | 'light' | 'dark'      -> <html data-theme="light|dark">
//   textSize  'normal' | 'large' | 'xlarge'                        -> <html data-text="…">   (css/app.css)
//   hours     'hm' (7h30) | 'decimal' (7,50 h)                     -> read by js/util.js through Display.js
(function () {
  var KEY = 'tg_display_v1';
  var DEFAULTS = { theme: 'auto', textSize: 'normal', hours: 'hm' };
  var ALLOWED = { theme: ['auto', 'light', 'dark'], textSize: ['normal', 'large', 'xlarge'], hours: ['hm', 'decimal'] };
  var prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { prefs = {}; }
  for (var k in DEFAULTS) if (ALLOWED[k].indexOf(prefs[k]) < 0) prefs[k] = DEFAULTS[k];

  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var listeners = [];
  function apply() {
    var dark = prefs.theme === 'dark' || (prefs.theme === 'auto' && media && media.matches);
    var root = document.documentElement;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.setAttribute('data-text', prefs.textSize);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0f172a' : '#4f46e5');
  }
  if (media) {
    var onChange = function () { apply(); listeners.forEach(function (fn) { fn(prefs); }); };
    if (media.addEventListener) media.addEventListener('change', onChange); else if (media.addListener) media.addListener(onChange);
  }
  apply();

  window.tgDisplay = {
    get: function () { return { theme: prefs.theme, textSize: prefs.textSize, hours: prefs.hours }; },
    set: function (patch) {
      for (var k in patch) if (ALLOWED[k] && ALLOWED[k].indexOf(patch[k]) >= 0) prefs[k] = patch[k];
      try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (e) { /* storage blocked: the choice lasts until the page closes */ }
      apply();
      listeners.forEach(function (fn) { fn(prefs); });
    },
    onChange: function (fn) { listeners.push(fn); },
    isDark: function () { return document.documentElement.getAttribute('data-theme') === 'dark'; },
  };
})();
