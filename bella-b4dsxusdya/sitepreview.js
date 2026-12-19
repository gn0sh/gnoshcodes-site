// Added only to the TEST copy of the website: asks for the code, then shows the page and the feedback helper.
// This keeps casual visitors out. It isn't a vault: the pages' text can be read in the public code. No records are in it.
'use strict';
(function () {
  const api = makeApi('tablet', localStorage);                // the same code as the front tablet
  const page = (location.pathname.split('/').pop() || 'index.html').replace('.html', '');
  const where = () => 'site-' + (page === 'index' ? 'home' : page);
  const open = () => { document.documentElement.classList.remove('locked'); feedbackHelper(api, where); };
  if (api.signedIn) return open();
  const gate = h('div', { id: 'gate' }, codeScreen(api, 'A first look at the new website', 'Type the code that came with this link.', () => { gate.remove(); open(); }));
  document.body.prepend(gate);
})();
