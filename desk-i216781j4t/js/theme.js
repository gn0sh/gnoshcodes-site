// Loaded first, as a classic script, so the page never flashes the wrong theme.
// Inline scripts are blocked by the page's CSP, which is why this lives in a file.
(function () {
  if (location.protocol === "http:" && /(^|\.)gnoshcodes\.com$/.test(location.hostname)) {
    location.replace("https://" + location.host + location.pathname + location.search + location.hash);
  }
  var m = window.matchMedia("(prefers-color-scheme: dark)");
  var r = document.documentElement;
  function set() { r.setAttribute("data-theme", m.matches ? "dark" : "light"); }
  set();
  if (m.addEventListener) m.addEventListener("change", set);
})();
