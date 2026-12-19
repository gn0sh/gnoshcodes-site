// Two small jobs: the phone menu and the print button. The site works without this file.
document.documentElement.classList.add('js');
document.addEventListener('DOMContentLoaded', function () {
  var button = document.querySelector('.menu-button');
  var nav = document.getElementById('site-nav');
  function setMenu(open) {
    button.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
  }
  button.addEventListener('click', function () {
    setMenu(button.getAttribute('aria-expanded') !== 'true');
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
      setMenu(false);
      button.focus();
    }
  });
  var print = document.querySelector('.print-button');
  if (print) print.addEventListener('click', function () { window.print(); });
});
