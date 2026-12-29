// The Numbers screen: totals for any stretch of time, ready to print. No names ever appear here. Loaded before staff.js.
'use strict';
const monthEnd = (d) => plusDays(plusDays(d.slice(0, 8) + '01', 31).slice(0, 8) + '01', -1);
function numberRanges() {
  const t = board.day, y = Number(t.slice(0, 4)), last = plusDays(t.slice(0, 8) + '01', -1);
  return [['This month', t.slice(0, 8) + '01', t], ['Last month', last.slice(0, 8) + '01', last], ['This year', y + '-01-01', t], ['Last year', (y - 1) + '-01-01', (y - 1) + '-12-31']];
}
function drawNumbers() {
  const ranges = numberRanges(), out = h('div', { 'aria-live': 'polite' }), msg = h('p', { class: 'problem', role: 'alert' });
  let turn = 0;
  const from = h('input', { id: 'n-from', type: 'date', max: board.day, onchange: () => load() }), to = h('input', { id: 'n-to', type: 'date', max: board.day, onchange: () => load() });
  const picks = h('div', { class: 'modes wrapping', role: 'group', 'aria-label': 'Which dates' }, ranges.map(([name, a, b]) => h('button', { 'data-a': a, 'data-b': b, onclick: () => { from.value = a; to.value = b; load(); } }, name)));
  async function load() {
    for (const b of picks.children) b.setAttribute('aria-pressed', String(b.dataset.a === from.value && b.dataset.b === to.value));
    const mine = ++turn;
    msg.textContent = '';
    try { const d = await send('numbers', { from: from.value, to: to.value }); if (mine === turn) show(d); } catch (e) { if (mine === turn) { msg.textContent = e.message; out.replaceChildren(); } }
  }
  function show(d) {
    const big = (n, label, small) => h('div', {}, h('dd', {}, n.toLocaleString('en-US')), h('dt', {}, label, small && h('small', {}, small)));
    const items = board.settings.items.map((k) => [k.name, d.items[k.id] || 0]);
    const other = Object.entries(d.items).filter(([id]) => !board.settings.items.some((k) => k.id === id)).reduce((a, [, n]) => a + n, 0);
    if (other) items.push(['Items no longer on the list', other]);
    const table = (caption, heads, rows) => h('table', {}, h('caption', {}, caption), h('thead', {}, h('tr', {}, heads.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x, i) => (i ? h('td', {}, x.toLocaleString('en-US')) : h('th', { scope: 'row' }, x)))))));
    out.replaceChildren(h('h2', { class: 'span' }, niceDate(d.from, true) + ' to ' + niceDate(d.to, true)),
      h('dl', { class: 'big-numbers' }, big(d.people, 'people helped', 'each person counted once'), big(d.visits, 'visits'), big(d.total, 'items given'), big(d.fresh, 'first-time visitors')),
      d.visits ? h('div', { class: 'tables' }, table('What went out', ['Item', 'Number'], items),
        table('Month by month', ['Month', 'Visits', 'People', 'Items'], d.months.map((m) => [MONTHS[Number(m.month.slice(5)) - 1] + ' ' + m.month.slice(0, 4), m.visits, m.people, m.items])))
        : h('p', { class: 'empty' }, 'No visits in these dates.'),
      h('div', { class: 'actions' }, h('button', { class: 'main', onclick: () => window.print() }, 'Print this')));
  }
  [, from.value, to.value] = ranges[2];
  $('main').replaceChildren(h('div', { id: 'view', class: 'wide numbers' }, h('h1', {}, 'Numbers'),
    h('p', { class: 'soft' }, 'For donors, grants and your own planning. No names are shown here.'),
    h('div', { class: 'controls' }, picks, h('div', { class: 'pair' }, h('div', {}, h('label', { for: 'n-from' }, 'From'), from), h('div', {}, h('label', { for: 'n-to' }, 'To'), to))), msg, out));
  load();
}
