// SAMPLE booking page. Nothing typed here is sent or saved; it is forgotten when the page closes.
// On the real site, the booking tool does this job.
document.addEventListener('DOMContentLoaded', function () {
  var box = document.getElementById('booking');
  var HOURS = ['9:00 am', '10:00 am', '11:00 am', '1:00 pm', '2:00 pm'];
  var CLOSED = ['12-24', '12-25', '1-1'];
  var days = [], booked = null, pick = { day: 0, time: null }, reason = '';
  var form = { name: 'Sample Shopper', email: 'sample@example.com', phone: '931-555-0100', more: false };

  for (var d = new Date(), i = 0; days.length < 6 && i < 40; i++) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() >= 3 && d.getDay() <= 5 && CLOSED.indexOf((d.getMonth() + 1) + '-' + d.getDate()) < 0) days.push(new Date(d));
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function long(i) { return days[i].toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }); }
  function when(p) { return long(p.day) + ' at ' + HOURS[p.time]; }
  // A few times are shown as taken, so the sample looks like a normal week.
  function taken(day, t) { return (day * 3 + t * 2) % 5 === 0; }
  function show(html, focus) {
    box.innerHTML = html;
    if (focus) { var h = box.querySelector('h2'); h.tabIndex = -1; h.focus(); h.scrollIntoView({ block: 'center' }); }
  }

  function drawForm(focus) {
    show('<form class="flow" novalidate>' +
      '<h2>Pick a time</h2>' +
      '<fieldset class="choices"><legend>Day</legend>' + days.map(function (x, i) {
        return '<label><input type="radio" name="day" value="' + i + '"' + (i === pick.day ? ' checked' : '') + '><span>' + x.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + '</span></label>';
      }).join('') + '</fieldset>' +
      '<fieldset class="choices"><legend>Time on ' + long(pick.day) + '</legend>' + HOURS.map(function (h, t) {
        var off = taken(pick.day, t);
        return '<label><input type="radio" name="time" value="' + t + '"' + (off ? ' disabled' : '') + (t === pick.time ? ' checked' : '') + '><span>' + h + (off ? '<small>Taken</small>' : '') + '</span></label>';
      }).join('') + '</fieldset>' +
      '<div class="fields">' +
      '<div><label for="b-name">Name</label><input id="b-name" autocomplete="off" value="' + esc(form.name) + '"></div>' +
      '<div><label for="b-email">Email</label><input id="b-email" type="email" autocomplete="off" value="' + esc(form.email) + '"></div>' +
      '<div><label for="b-phone">Phone</label><input id="b-phone" type="tel" autocomplete="off" value="' + esc(form.phone) + '"></div></div>' +
      '<label class="tick"><input type="checkbox" id="b-more"' + (form.more ? ' checked' : '') + '><span>I need more time, or I’m shopping for family too</span></label>' +
      '<p class="problem" role="alert">' + esc(reason) + '</p>' +
      '<div class="buttons"><button class="button">Book this time</button></div></form>', focus);
  }
  function drawDone(title) {
    show('<div class="flow"><h2>' + title + '</h2><p class="lead">' + when(booked) + '<br>108 Kraft Street, Clarksville</p>' +
      (booked.more ? '<p>We’ll plan for extra time, so you don’t need a second appointment.</p>' : '') +
      '<p>Can’t make it? Please cancel so someone else can have the time.</p>' +
      '<div class="buttons"><button class="button" data-do="again">Try to book another</button><button class="button plain" data-do="cancel">Cancel this appointment</button></div></div>', true);
  }
  function drawLimit() {
    show('<div class="flow"><h2>You already have a time with us</h2><p class="lead">You’re booked for ' + when(booked) + '.</p>' +
      '<p>We book one visit at a time so everyone gets a turn. You can book your next one after you’ve come to this one.</p>' +
      '<div class="buttons"><button class="button" data-do="move">Move it to ' + when(pick) + '</button><button class="button plain" data-do="keep">Keep my time</button></div>' +
      '<p>Need longer, or shopping for family? <a href="visit.html#message">Send us a message</a> and we’ll help.</p></div>', true);
  }
  function read() {
    form = { name: document.getElementById('b-name').value.trim(), email: document.getElementById('b-email').value.trim(), phone: document.getElementById('b-phone').value.trim(), more: document.getElementById('b-more').checked };
  }

  box.addEventListener('change', function (e) {
    if (e.target.name === 'day') { read(); pick = { day: +e.target.value, time: null }; reason = ''; drawForm(); box.querySelector('[name=day]:checked').focus(); }
    if (e.target.name === 'time') pick.time = +e.target.value;
  });
  box.addEventListener('submit', function (e) {
    e.preventDefault(); read();
    reason = pick.time === null ? 'Please pick a time.' : !form.name ? 'Please add your name.' : !/^\S+@\S+\.\S+$/.test(form.email) ? 'Please check your email address.' : form.phone.replace(/\D/g, '').length < 10 ? 'Please add a phone number with the area code.' : '';
    if (reason) { drawForm(); box.querySelector(pick.time === null ? '[name=time]:enabled' : !form.name ? '#b-name' : /email/.test(reason) ? '#b-email' : '#b-phone').focus(); return; }
    if (booked && booked.email === form.email.toLowerCase()) return drawLimit();
    booked = { day: pick.day, time: pick.time, email: form.email.toLowerCase(), more: form.more };
    drawDone('You’re booked');
  });
  box.addEventListener('click', function (e) {
    var b = e.target.closest('[data-do]'); if (!b) return;
    var a = b.getAttribute('data-do');
    if (a === 'again') { pick = { day: Math.min(booked.day + 1, days.length - 1), time: null }; drawForm(true); }
    if (a === 'cancel') { booked = null; pick = { day: 0, time: null }; drawForm(true); }
    if (a === 'move') { booked.day = pick.day; booked.time = pick.time; booked.more = form.more; drawDone('Your time has moved'); }
    if (a === 'keep') drawDone('Your time is unchanged');
  });
  drawForm();
});
