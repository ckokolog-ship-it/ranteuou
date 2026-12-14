// app.js -- the pages of the appointments: they speak to /api/ (rv-api) with the token of their login
// (sessionStorage: this tab only). The rules are in the database; a page only shows them and asks.

// a part of a page that is not there (null, undefined, false) is left out, also where children are replaced or
// added (else the DOM writes the word "null")
for (const name of ['replaceChildren', 'append', 'prepend']) {
  const dom = Element.prototype[name];
  Element.prototype[name] = function (...kids) {
    return dom.apply(this, kids.filter((k) => k !== null && k !== undefined && k !== false));
  };
}

// (style: an object, set through the CSSOM: the CSP allows no style="" attribute)
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else if (k === 'style') for (const [p, s] of Object.entries(v)) { if (s !== null && s !== undefined) e.style.setProperty(p, s); }
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().map((k) => (k === null || k === undefined || k === false || k instanceof Node ? k : String(k))));
  return e;
}
const $ = (q) => document.querySelector(q);
const main = () => $('#main');
function show(...kids) { main().replaceChildren(...kids); }

const EUR = new Intl.NumberFormat('el-GR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (v) => (v === null || v === undefined || v === '' ? '' : EUR.format(Number(v)));
const DAYS = ['', 'Δευτέρα', 'Τρίτη', 'Τετάρτη', 'Πέμπτη', 'Παρασκευή', 'Σάββατο', 'Κυριακή'];
const STATUS = { B: 'Κλεισμένο', C: 'Επιβεβαιώθηκε', A: 'Ήρθε', D: 'Ολοκληρώθηκε', N: 'Δεν ήρθε', X: 'Ακυρώθηκε' };
const KIND = { XRAY: 'Ακτινογραφία', US: 'Υπέρηχος', PDF: 'Εξέταση (PDF)', IMG: 'Εικόνα', OTHER: 'Άλλο' };
const RKIND = { D: 'Ιατρός', R: 'Αίθουσα', M: 'Μηχάνημα' };
const ROLE = { VIEW: 'Μόνο ημερολόγιο', DESK: 'Γραμματεία', DOCTOR: 'Ιατρός', ADMIN: 'Διαχειριστής' };
function day(iso) {
  if (!iso) return '';
  const [d, t] = String(iso).split('T');
  const [y, m, dd] = d.split('-');
  return `${dd}/${m}/${y}` + (t ? ' ' + t.slice(0, 5) : '');
}
const hm = (iso) => String(iso).split('T')[1].slice(0, 5);
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoDay(new Date());
function addDays(iso, n) { const d = new Date(iso + 'T12:00'); d.setDate(d.getDate() + n); return isoDay(d); }
const dowOf = (iso) => ((new Date(iso + 'T12:00').getDay() + 6) % 7) + 1;            // 1 Monday .. 7 Sunday
const minOf = (iso) => { const [h, m] = hm(iso).split(':'); return Number(h) * 60 + Number(m); };
const clock = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const toMin = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s).trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
function size(b) {
  const n = Number(b);
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}
const fullName = (r) => `${r.last_name} ${r.first_name}`;

// -- the session and the service -----------------------------------------------------------------------------

let session = null;
try { session = JSON.parse(sessionStorage.getItem('rv.session') || 'null'); } catch (e) { session = null; }
const ROLES = ['VIEW', 'DESK', 'DOCTOR', 'ADMIN'];
const may = (role) => !!session && ROLES.indexOf(session.role) >= ROLES.indexOf(role);

async function api(path, body, raw) {
  const opts = { headers: {} };
  if (session) opts.headers.Authorization = 'Bearer ' + session.token;
  if (raw !== undefined) {
    opts.method = 'POST';
    opts.headers['Content-Type'] = 'application/octet-stream';
    opts.body = raw;
  } else if (body !== undefined) {
    opts.method = 'POST';
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch('/api/' + path, opts);
  let data = null;
  try { data = await r.json(); } catch (e) { data = null; }
  if (r.status === 401 && path !== 'auth/login') {
    logout(false);
    throw new Error((data && data.message) || 'Χρειάζεται σύνδεση');
  }
  if (!r.ok) {
    const e = new Error((data && data.message) || 'Σφάλμα ' + r.status);
    e.code = data && data.error;
    e.status = r.status;
    throw e;
  }
  return data;
}

let toastTimer = null;
function toast(text, bad) {
  const t = $('#toast');
  t.textContent = text;
  t.className = 'on' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, bad ? 6000 : 2500);
}
const fail = (e) => toast(e.message, true);

function logout(ask) {
  if (ask && session) api('auth/logout', {}).catch(() => {});
  session = null;
  lists = null;
  try { sessionStorage.removeItem('rv.session'); } catch (e) { /* (private window) */ }
  route();
}

// -- the frame: the menu by role -----------------------------------------------------------------------------

const MENU = [
  ['#/diary', 'Ημερολόγιο', 'VIEW'],
  ['#/clients', 'Πελάτες', 'DESK'],
  ['#/reminders', 'Υπενθυμίσεις', 'DESK'],
  ['#/setup', 'Ρυθμίσεις', 'ADMIN'],
  ['#/users', 'Χρήστες', 'ADMIN'],
];

function frame(hash) {
  $('#top').hidden = !session;
  if (!session) return;
  $('#who').textContent = `${session.username} (${ROLE[session.role] || session.role})`;
  $('#nav').replaceChildren(...MENU.filter((m) => may(m[2]))
    .map(([h, t]) => el('a', { href: h, class: hash.startsWith(h) || (h === '#/clients' && hash.startsWith('#/client/')) ? 'on' : null }, t)));
}

function table(cols, rows) {
  return el('div', { class: 'table-wrap' }, el('table', {},
    el('thead', {}, el('tr', {}, cols.map(([t, c]) => el('th', { class: c || null }, t)))),
    el('tbody', {}, rows.length ? rows : el('tr', {}, el('td', { colspan: cols.length, class: 'muted' }, 'Τίποτα')))));
}
const tag = (s) => el('span', { class: 'tag s' + s }, STATUS[s] || s);

let lists = null;            // the resources, services, hours, settings: once per login (again after a change)
async function getLists(again) {
  if (!lists || again) lists = await api('lists');
  return lists;
}
function options(rows, value, label, blank) {
  return [blank !== undefined ? el('option', { value: '' }, blank) : null,
    ...rows.map((r) => el('option', { value: String(r[value]) }, label(r)))];
}
const active = (rows) => rows.filter((r) => r.active === 'Y');

// a dialog over the page: its content, closed by Esc, a click outside, or its "Κλείσιμο"
function dialog(title, body, wide) {
  const d = el('dialog', { class: wide ? 'wide' : null }, el('h2', {}, title), body,
    el('div', { class: 'buttons' }, el('button', { type: 'button', onclick: () => d.close() }, 'Κλείσιμο')));
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (ev) => { if (ev.target === d) d.close(); });
  document.body.append(d);
  d.showModal();
  return d;
}

// -- the login -----------------------------------------------------------------------------------------------

function loginPage() {
  const name = el('input', { name: 'username', autocomplete: 'username', required: true, autofocus: true });
  const pw = el('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const msg = el('p', { class: 'neg', role: 'alert' });
  show(el('section', { class: 'panel login' }, el('h1', {}, 'Ραντεβού'),
    el('p', { class: 'muted' }, 'Με τον χρήστη και τον κωδικό του bank.'),
    el('form', {
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.textContent = '';
        try {
          session = await api('auth/login', { username: name.value, password: pw.value });
          try { sessionStorage.setItem('rv.session', JSON.stringify(session)); } catch (e) { /* (private window) */ }
          lists = null;
          if (!location.hash || location.hash === '#/login') location.hash = '#/diary';
          else route();
        } catch (e) { msg.textContent = e.message; pw.value = ''; pw.focus(); }
      },
    }, el('label', {}, 'Χρήστης', name), el('label', {}, 'Κωδικός', pw), msg,
    el('button', { class: 'primary', type: 'submit' }, 'Σύνδεση'))));
}

// -- the diary: a day, a column per doctor or room; a free slot booked, an appointment opened ----------------

async function diaryPage(params, live) {
  const L = await getLists(params.has('again'));
  const d = params.get('day') || today();
  const only = params.get('resource_id') || '';
  const forClient = params.get('client') || '';
  const res = active(L.resources).filter((r) => !only || String(r.id) === only);
  const ag = await api(`agenda?from=${d}&to=${d}` + (only ? '&resource_id=' + only : ''));
  if (!live()) return;
  const go = (nd, ro) => {
    const s = new URLSearchParams({ day: nd, resource_id: ro === undefined ? only : ro });
    if (forClient) s.set('client', forClient);
    location.hash = '#/diary?' + s;
  };
  const dayIn = el('input', { type: 'date', value: d, onchange: () => go(dayIn.value) });
  const resIn = el('select', { onchange: () => go(d, resIn.value) }, options(active(L.resources), 'id', (r) => r.name, 'Όλοι'));
  resIn.value = only;
  const dow = dowOf(d);
  const slot = L.slot_min || 15;
  const hours = L.hours.filter((h) => h.dow === dow);
  const off = (rid) => ag.off.find((o) => o.resource_id === null || o.resource_id === undefined || o.resource_id === rid);
  // the rows: from the earliest opening to the latest closing (and any appointment outside them)
  let lo = Math.min(...hours.map((h) => h.min_from), ...ag.rows.map((a) => minOf(a.starts_at)));
  let hi = Math.max(...hours.map((h) => h.min_to), ...ag.rows.map((a) => minOf(a.ends_at)));
  if (!isFinite(lo)) { lo = 8 * 60; hi = 20 * 60; }
  lo = Math.floor(lo / 60) * 60;
  hi = Math.ceil(hi / slot) * slot;
  const n = (hi - lo) / slot;
  const grid = el('div', { class: 'diary', style: { 'grid-template-columns': `3.5em repeat(${res.length}, minmax(150px, 1fr))` } });
  grid.append(el('div', { class: 'head', style: { 'grid-column': '1', 'grid-row': '1' } }, ''));
  for (let i = 0; i < n; i++) {
    const t = lo + i * slot;
    grid.append(el('div', { class: 'time', style: { 'grid-column': '1', 'grid-row': String(i + 2) } }, t % 60 === 0 || slot >= 30 ? clock(t) : ''));
  }
  const isPast = (t) => new Date(`${d}T${clock(t)}`) < new Date();
  res.forEach((r, k) => {
    const col = String(k + 2);
    const o = off(r.id);
    grid.append(el('div', { class: 'head', title: r.name, style: { 'grid-column': col, 'grid-row': '1' } },
      el('span', { class: 'dot', style: { '--c': r.color } }), r.name, o ? el('div', { class: 'neg' }, 'Κλειστό' + (o.reason ? ': ' + o.reason : '')) : null));
    const mine = hours.filter((h) => h.resource_id === r.id);
    for (let i = 0; i < n; i++) {
      const t = lo + i * slot;
      const open = !o && mine.some((h) => t >= h.min_from && t < h.min_to);
      const pos = { 'grid-column': col, 'grid-row': String(i + 2) };
      if (open && may('DESK') && !isPast(t)) {
        grid.append(el('button', { class: 'free', type: 'button', style: pos, title: `${r.name} ${clock(t)}`, 'aria-label': `Νέο ραντεβού ${r.name} ${clock(t)}`,
          onclick: () => bookDialog(L, { resource_id: r.id, starts_at: `${d}T${clock(t)}`, client_id: forClient }) }));
      } else {
        grid.append(el('div', { class: open ? 'free' : 'closed', style: pos }));
      }
    }
    for (const a of ag.rows.filter((x) => x.resource_id === r.id && x.status !== 'X')) {
      const from = Math.max(0, Math.round((minOf(a.starts_at) - lo) / slot));
      const span = Math.max(1, Math.round((minOf(a.ends_at) - minOf(a.starts_at)) / slot));
      grid.append(el('button', { type: 'button', class: 'appt s' + a.status,
        style: { 'grid-column': col, 'grid-row': `${from + 2} / span ${span}`, '--c': a.service_color || r.color },
        onclick: () => apptDialog(L, a) },
      el('b', {}, `${hm(a.starts_at)} ${a.last_name} ${a.first_name}`), el('br'),
      a.service_name, a.status !== 'B' ? ' · ' + STATUS[a.status] : '', a.payment_id ? ' · €' : '', a.files ? ` · ${a.files} αρχ.` : ''));
    }
  });
  const cancelled = ag.rows.filter((a) => a.status === 'X');
  show(el('h1', {}, `${DAYS[dow]} ${day(d)}`),
    el('div', { class: 'panel daybar' },
      el('button', { type: 'button', onclick: () => go(addDays(d, -1)), 'aria-label': 'Προηγούμενη ημέρα' }, '‹'),
      el('button', { type: 'button', onclick: () => go(today()) }, 'Σήμερα'),
      el('button', { type: 'button', onclick: () => go(addDays(d, 1)), 'aria-label': 'Επόμενη ημέρα' }, '›'),
      el('label', {}, 'Ημέρα', dayIn), el('label', {}, 'Ιατρός / αίθουσα', resIn),
      forClient ? el('span', { class: 'tag sC' }, 'Νέο ραντεβού για τον πελάτη: πάτα σε μια ελεύθερη ώρα') : null),
    res.length ? grid : el('p', { class: 'muted' }, 'Δεν υπάρχουν ιατροί ή αίθουσες: τους βάζει ένας διαχειριστής στις Ρυθμίσεις.'),
    cancelled.length ? el('h2', {}, 'Ακυρωμένα') : null,
    cancelled.length ? table([['Ώρα'], ['Πελάτης'], ['Ιατρός / αίθουσα'], ['Λόγος']], cancelled.map((a) =>
      el('tr', { class: 'x' }, el('td', {}, hm(a.starts_at)), el('td', {}, fullName(a)), el('td', {}, a.resource_name), el('td', {}, a.cancel_reason || '')))) : null);
}

// a new appointment: the client (found, or a new one), the service, the time; or the free times of a day
function bookDialog(L, at) {
  let client = null;
  const q = el('input', { placeholder: 'επώνυμο, τηλέφωνο ή ΑΜΚΑ', autocomplete: 'off' });
  const picks = el('div', { class: 'picks', role: 'listbox', 'aria-label': 'Πελάτες' });
  const picked = el('p', { class: 'muted' }, 'Διάλεξε πελάτη.');
  const setClient = (c) => { client = c; picked.replaceChildren(el('b', {}, fullName(c)), c.phone ? ' · ' + c.phone : ''); picks.replaceChildren(); };
  let timer = null;
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (q.value.trim().length < 2) { picks.replaceChildren(); return; }
      try {
        const rows = await api('clients?q=' + encodeURIComponent(q.value.trim()));
        picks.replaceChildren(...active(rows).slice(0, 20).map((c) => el('button', { type: 'button', role: 'option', onclick: () => setClient(c) },
          `${fullName(c)}`, c.phone ? ` · ${c.phone}` : '', c.amka ? ` · ΑΜΚΑ ${c.amka}` : '')));
        if (!rows.length) picks.replaceChildren(el('p', { class: 'muted' }, 'Κανείς: γράψε τον νέο πελάτη παρακάτω.'));
      } catch (e) { fail(e); }
    }, 250);
  });
  const nl = el('input', { placeholder: 'Επώνυμο' });
  const nf = el('input', { placeholder: 'Όνομα' });
  const np = el('input', { placeholder: 'Τηλέφωνο', type: 'tel' });
  const res = el('select', { required: true }, options(active(L.resources), 'id', (r) => r.name));
  res.value = String(at.resource_id);
  const svc = el('select', { required: true }, options(active(L.services), 'id', (s) => `${s.name} (${s.minutes}')`));
  const when = el('input', { type: 'datetime-local', required: true, value: at.starts_at, step: 60 * (L.slot_min || 15) });
  const note = el('input', { placeholder: 'σημείωση' });
  const force = el('input', { type: 'checkbox' });
  const msg = el('p', { class: 'neg', role: 'alert' });
  const free = el('div', { class: 'buttons' });
  const showFree = async () => {
    try {
      const rows = await api(`slots?resource_id=${res.value}&service_id=${svc.value}&day=${when.value.slice(0, 10)}`);
      free.replaceChildren(...(rows.length ? rows.map((s) => el('button', { type: 'button', onclick: () => { when.value = s.starts_at.slice(0, 16); } }, hm(s.starts_at)))
        : [el('span', { class: 'muted' }, 'Καμία ελεύθερη ώρα εκείνη την ημέρα')]));
    } catch (e) { fail(e); }
  };
  const d = dialog('Νέο ραντεβού', el('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      msg.textContent = '';
      try {
        let cid = client && client.id;
        if (!cid) {
          if (!nl.value.trim() || !nf.value.trim()) throw new Error('Διάλεξε πελάτη ή γράψε επώνυμο και όνομα νέου');
          cid = (await api('clients', { last_name: nl.value, first_name: nf.value, phone: np.value })).id;
        }
        await api('appts', { client_id: cid, resource_id: res.value, service_id: svc.value, starts_at: when.value, note: note.value, force: force.checked });
        d.close();
        toast('Το ραντεβού κλείστηκε');
        route();
      } catch (e) { msg.textContent = e.message; }
    },
  }, el('label', {}, 'Πελάτης', q), picks, picked,
  el('details', {}, el('summary', {}, 'Νέος πελάτης'), el('div', { class: 'grid2' }, nl, nf, np)),
  el('div', { class: 'grid2' }, el('label', {}, 'Ιατρός / αίθουσα', res), el('label', {}, 'Υπηρεσία', svc)),
  el('label', {}, 'Ημέρα και ώρα', when),
  el('div', {}, el('button', { type: 'button', onclick: showFree }, 'Ελεύθερες ώρες της ημέρας'), free),
  el('label', {}, 'Σημείωση', note),
  el('label', { class: 'row' }, el('span', {}, force, ' Και εκτός ωραρίου ή πάνω σε άλλο ραντεβού')), msg,
  el('div', { class: 'buttons' }, el('button', { class: 'primary', type: 'submit' }, 'Κλείσιμο ραντεβού'))));
  if (at.client_id) api('clients/' + at.client_id).then(setClient).catch(fail);
  else q.focus();
}

// an appointment: its client, its status changed, moved, its note
const NEXT = { B: ['C', 'A', 'N', 'X'], C: ['A', 'N', 'X'], A: ['D', 'B'], N: ['B'], D: [], X: [] };
const NEXT_WORD = { C: 'Επιβεβαίωση', A: 'Ήρθε', D: 'Ολοκληρώθηκε', N: 'Δεν ήρθε', X: 'Ακύρωση', B: 'Πίσω σε κλεισμένο' };
function apptDialog(L, a) {
  const msg = el('p', { class: 'neg', role: 'alert' });
  const done = (text) => { d.close(); toast(text); route(); };
  const act = (fn) => async () => { msg.textContent = ''; try { await fn(); } catch (e) { msg.textContent = e.message; } };
  const desk = may('DESK');
  const when = el('input', { type: 'datetime-local', value: a.starts_at.slice(0, 16), step: 60 * (L.slot_min || 15) });
  const res = el('select', {}, options(active(L.resources), 'id', (r) => r.name));
  res.value = String(a.resource_id);
  const force = el('input', { type: 'checkbox' });
  const note = el('textarea', { rows: 2 }, a.note || '');
  // its payment: once, arrived or done; its amount the price of its service unless changed
  const amount = el('input', { type: 'number', name: 'amount', min: '0.01', step: '0.01', class: 'w6', value: a.price == null ? '' : String(a.price) });
  const method = el('select', { name: 'method' }, el('option', { value: 'CASH' }, 'Μετρητά'), el('option', { value: 'CARD' }, 'Κάρτα'));
  const next = a.payment_id ? NEXT[a.status].filter((s) => s === 'D') : NEXT[a.status];
  const paid = a.payment_id ? el('p', { class: 'paid' }, `Εισπράχθηκε ${money(a.paid)} € (${a.paid_method === 'CARD' ? 'κάρτα' : 'μετρητά'})`,
    desk ? el('button', { type: 'button', class: 'link danger', onclick: act(async () => {
      const reason = prompt('Ο λόγος της ακύρωσης της είσπραξης:');
      if (reason === null) return;
      await api(`payments/${a.payment_id}/cancel`, { reason });
      done('Η είσπραξη ακυρώθηκε');
    }) }, ' Ακύρωση είσπραξης') : null)
    : desk && 'AD'.includes(a.status) ? el('div', { class: 'row pay' }, el('label', {}, 'Ποσό €', amount), el('label', {}, 'Τρόπος', method),
      el('button', { type: 'button', class: 'primary', onclick: act(async () => {
        await api(`appts/${a.id}/pay`, { amount: amount.value || null, method: method.value });
        done(`Εισπράχθηκαν ${money(amount.value || a.price)} €: ${a.last_name}`);
      }) }, 'Είσπραξη')) : null;
  const d = dialog(`${hm(a.starts_at)}–${hm(a.ends_at)} ${a.last_name} ${a.first_name}`, el('div', { class: 'stack' },
    el('p', {}, tag(a.status), ' ', a.service_name, ' · ', a.resource_name, ' · ', day(a.starts_at),
      a.phone ? el('span', {}, ' · ', el('a', { href: 'tel:' + a.phone }, a.phone)) : null),
    desk ? el('p', {}, el('a', { href: '#/client/' + a.client_id, onclick: () => d.close() }, 'Η καρτέλα του πελάτη'),
      may('DOCTOR') ? el('span', {}, ' · ', el('a', { href: `#/client/${a.client_id}?appt=${a.id}`, onclick: () => d.close() }, 'Αρχεία / αγωγή του ραντεβού')) : null,
      a.files ? ` (${a.files} αρχεία στο ραντεβού)` : '') : null,
    paid,
    a.reminded ? el('p', { class: 'muted reminded' }, 'Στάλθηκε υπενθύμιση: ', a.reminded.split(',').map((x) => (x === 'SMS' ? 'SMS' : 'email')).join(', ')) : null,
    desk && next.length ? el('div', { class: 'buttons' }, next.map((s) => el('button', {
      type: 'button', class: s === 'X' || s === 'N' ? 'danger' : (s === 'A' || s === 'D' ? 'primary' : null),
      onclick: act(async () => {
        let reason = null;
        if (s === 'X') {
          reason = prompt('Ο λόγος της ακύρωσης:');
          if (reason === null) return;
        }
        await api(`appts/${a.id}/status`, { status: s, reason });
        done(NEXT_WORD[s] + ': ' + a.last_name);
      }) }, NEXT_WORD[s]))) : null,
    desk && 'BC'.includes(a.status) ? el('details', {}, el('summary', {}, 'Μετακίνηση'), el('div', { class: 'stack' },
      el('div', { class: 'grid2' }, el('label', {}, 'Νέα ώρα', when), el('label', {}, 'Ιατρός / αίθουσα', res)),
      el('label', { class: 'row' }, el('span', {}, force, ' Και εκτός ωραρίου ή πάνω σε άλλο ραντεβού')),
      el('div', { class: 'buttons' }, el('button', { type: 'button', class: 'primary', onclick: act(async () => {
        await api(`appts/${a.id}/move`, { starts_at: when.value, resource_id: res.value, force: force.checked });
        done('Μετακινήθηκε');
      }) }, 'Μετακίνηση')))) : null,
    desk ? el('label', {}, 'Σημείωση', note) : (a.note ? el('p', {}, a.note) : null),
    desk ? el('div', { class: 'buttons' }, el('button', { type: 'button', onclick: act(async () => {
      await api(`appts/${a.id}/note`, { note: note.value });
      done('Η σημείωση γράφτηκε');
    }) }, 'Αποθήκευση σημείωσης')) : null,
    el('p', { class: 'muted' }, `Το έκλεισε ${a.created_by || ''}` + (a.changed_by ? `, άλλαξε ${a.changed_by}` : '')), msg));
}

// -- the clients: found, a new one ---------------------------------------------------------------------------

async function clientsPage(params, live) {
  const qv = params.get('q') || '';
  const rows = await api('clients?q=' + encodeURIComponent(qv));
  if (!live()) return;
  const q = el('input', { name: 'q', value: qv, class: 'w20', placeholder: 'επώνυμο, τηλέφωνο ή ΑΜΚΑ' });
  show(el('h1', {}, 'Πελάτες'),
    el('form', { class: 'panel row', onsubmit: (ev) => { ev.preventDefault(); location.hash = '#/clients?q=' + encodeURIComponent(q.value); } },
      el('label', {}, 'Αναζήτηση', q), el('button', { type: 'submit' }, 'Εμφάνιση'),
      el('button', { type: 'button', class: 'primary', onclick: () => clientDialog(null) }, 'Νέος πελάτης')),
    table([['Ονοματεπώνυμο'], ['Τηλέφωνο'], ['ΑΜΚΑ', 'hide-phone'], ['Τελευταία επίσκεψη', 'hide-phone'], ['Επόμενο ραντεβού'], ['Αρχεία', 'num']],
      rows.map((c) => el('tr', { class: c.active === 'Y' ? null : 'x' },
        el('td', {}, el('a', { href: '#/client/' + c.id }, fullName(c))), el('td', {}, c.phone || ''),
        el('td', { class: 'hide-phone' }, c.amka || ''), el('td', { class: 'hide-phone' }, day(c.last_visit)),
        el('td', {}, day(c.next_appt)), el('td', { class: 'num' }, c.files || '')))),
    rows.length === 100 ? el('p', { class: 'muted' }, 'Τα πρώτα 100: γράψε περισσότερα για να βρεις τον πελάτη.') : null);
}

// a client: new, or corrected
function clientDialog(c) {
  const remind = el('input', { type: 'checkbox', name: 'remind_box', checked: !!c && c.remind === 'Y' });
  const f = (name, label, type) => el('label', {}, label, el('input', { name, type: type || 'text', value: c ? c[name] || '' : '' }));
  const msg = el('p', { class: 'neg', role: 'alert' });
  const form = el('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      msg.textContent = '';
      const body = Object.fromEntries(new FormData(form));
      body.remind = remind.checked ? 'Y' : 'N';
      delete body.remind_box;
      try {
        const out = await api(c ? 'clients/' + c.id : 'clients', body);
        d.close();
        toast(c ? 'Αποθηκεύτηκε' : 'Ο πελάτης γράφτηκε');
        if (c) route(); else location.hash = '#/client/' + out.id;
      } catch (e) { msg.textContent = e.message; }
    },
  }, el('div', { class: 'grid2' }, f('last_name', 'Επώνυμο'), f('first_name', 'Όνομα'), f('phone', 'Τηλέφωνο', 'tel'),
    f('email', 'Email', 'email'), f('birth_date', 'Ημερομηνία γέννησης', 'date'), f('amka', 'ΑΜΚΑ')),
  el('label', { class: 'row' }, el('span', {}, remind, ' Συμφωνεί να παίρνει υπενθύμιση την προηγούμενη μέρα (SMS στο κινητό, email)')),
  el('label', {}, 'Σημείωση', el('textarea', { name: 'note', rows: 2 }, c ? c.note || '' : '')), msg,
  el('div', { class: 'buttons' }, el('button', { class: 'primary', type: 'submit' }, 'Αποθήκευση')));
  const d = dialog(c ? fullName(c) : 'Νέος πελάτης', form);
}

// the card: the client, its appointments, its files (a doctor), who looked at it (an admin)
async function clientPage(params, live, id) {
  const c = await api('clients/' + id);
  if (!live()) return;
  const L = await getLists();
  show(el('h1', {}, fullName(c), c.active === 'Y' ? null : el('span', { class: 'tag sX' }, ' ανενεργός')),
    el('div', { class: 'panel' }, el('div', { class: 'grid2' },
      el('div', {}, el('div', { class: 'muted' }, 'Τηλέφωνο'), c.phone ? el('a', { href: 'tel:' + c.phone }, c.phone) : '—'),
      el('div', {}, el('div', { class: 'muted' }, 'Email'), c.email || '—'),
      el('div', {}, el('div', { class: 'muted' }, 'Γέννηση'), day(c.birth_date) || '—'),
      el('div', {}, el('div', { class: 'muted' }, 'ΑΜΚΑ'), c.amka || '—')),
    c.note ? el('p', {}, c.note) : null,
    c.meds ? allergiesPart(c) : null,
    el('div', { class: 'buttons' },
      el('button', { type: 'button', class: 'primary', onclick: () => { location.hash = '#/diary?client=' + c.id; } }, 'Νέο ραντεβού'),
      el('button', { type: 'button', onclick: () => clientDialog(c) }, 'Διόρθωση'),
      el('button', { type: 'button', class: c.active === 'Y' ? 'danger' : null, onclick: async () => {
        try { await api(`clients/${c.id}/active`, { active: c.active === 'Y' ? 'N' : 'Y' }); route(); } catch (e) { fail(e); }
      } }, c.active === 'Y' ? 'Απενεργοποίηση' : 'Ενεργοποίηση'))),
    el('h2', {}, 'Ραντεβού'),
    table([['Ημέρα'], ['Υπηρεσία'], ['Ιατρός / αίθουσα', 'hide-phone'], ['Κατάσταση'], ['Σημείωση', 'hide-phone']],
      c.appts.map((a) => el('tr', { class: a.status === 'X' ? 'x' : null },
        el('td', {}, el('a', { href: `#/diary?day=${a.starts_at.slice(0, 10)}` }, day(a.starts_at))), el('td', {}, a.service_name),
        el('td', { class: 'hide-phone' }, a.resource_name), el('td', {}, tag(a.status)),
        el('td', { class: 'hide-phone' }, a.status === 'X' ? a.cancel_reason || '' : a.note || '')))),
    c.meds ? medsPart(c, params) : null,
    c.files ? filesPart(c, L, params) : null,
    c.access ? el('details', { class: 'access' }, el('summary', {}, `Ποιος είδε την καρτέλα (${c.access.length})`),
      table([['Πότε'], ['Χρήστης'], ['Τι']], c.access.map((x) => el('tr', {},
        el('td', {}, day(x.at)), el('td', {}, x.username),
        el('td', {}, { VIEW: 'Καρτέλα', GET: 'Άνοιξε το αρχείο ', ADD: 'Ανέβασε το αρχείο ', HIDE: 'Έκρυψε το αρχείο ' }[x.action] + (x.what === 'FILE' ? x.ref_id : '')))))) : null);
}

// -- the medication of a client: its allergies (red, at its top), the drugs it takes, their history ------------
// (a record of the practice: not a prescription, no check of interactions)

function allergiesPart(c) {
  const box = el('div', { class: 'allergy' + (c.allergies ? ' on' : ''), role: c.allergies ? 'alert' : null });
  const view = () => box.replaceChildren(el('b', {}, 'Αλλεργίες: '), c.allergies || el('span', { class: 'muted' }, 'καμία γνωστή'),
    el('button', { type: 'button', class: 'link', onclick: edit }, 'Αλλαγή'));
  const edit = () => {
    const t = el('input', { value: c.allergies || '', maxlength: 500, placeholder: 'π.χ. Πενικιλίνη, ασπιρίνη', 'aria-label': 'Αλλεργίες' });
    box.replaceChildren(el('div', { class: 'row' }, el('label', { class: 'grow' }, 'Αλλεργίες', t),
      el('button', { type: 'button', class: 'primary', onclick: async () => {
        try { const r = await api(`clients/${c.id}/allergies`, { allergies: t.value }); c.allergies = r.allergies;
          box.className = 'allergy' + (c.allergies ? ' on' : ''); view(); toast('Αποθηκεύτηκε'); } catch (e) { fail(e); }
      } }, 'Αποθήκευση'), el('button', { type: 'button', onclick: view }, 'Άκυρο')));
    t.focus();
  };
  view();
  return box;
}

const MSTATE = { A: 'Λαμβάνει', E: 'Ολοκληρώθηκε', S: 'Διακόπηκε' };
const span = (m) => day(m.start_on) + (m.stopped_on ? ' – ' + day(m.stopped_on) : m.end_on ? ' – ' + day(m.end_on) : ' –');

function medsPart(c, params) {
  const now = c.meds.filter((m) => m.state === 'A');
  const past = c.meds.filter((m) => m.state !== 'A');
  const stop = (m) => {
    const why = el('input', { required: true, maxlength: 300, placeholder: 'π.χ. παρενέργεια, θεραπεύτηκε' });
    const on = el('input', { type: 'date', value: today(), min: m.start_on.slice(0, 10) });
    const d = dialog('Διακοπή: ' + m.drug, el('form', { class: 'stack', onsubmit: async (ev) => {
      ev.preventDefault();
      try { await api(`meds/${m.id}/stop`, { reason: why.value, on: on.value }); d.close(); toast('Η αγωγή διακόπηκε'); route(); } catch (e) { fail(e); }
    } }, el('label', {}, 'Λόγος', why), el('label', {}, 'Ημέρα', on),
    el('div', { class: 'buttons' }, el('button', { class: 'danger', type: 'submit' }, 'Διακοπή'))));
    why.focus();
  };
  const row = (m) => el('tr', { class: m.state === 'S' ? 'x' : null },
    el('td', {}, el('b', {}, m.drug), m.note ? el('div', { class: 'muted' }, m.note) : null),
    el('td', {}, m.dose || ''), el('td', {}, m.how || ''), el('td', {}, span(m)),
    el('td', { class: 'hide-phone' }, m.created_by, m.appt_at ? el('div', { class: 'muted' }, 'ραντεβού ' + day(m.appt_at)) : null),
    el('td', {}, m.state === 'A'
      ? el('button', { type: 'button', onclick: () => stop(m) }, 'Διακοπή')
      : el('span', { title: m.stop_reason || '' }, MSTATE[m.state], m.stop_reason ? el('div', { class: 'muted' }, m.stop_reason) : null)));
  const cols = [['Φάρμακο'], ['Δόση'], ['Οδηγίες'], ['Από – έως'], ['Ιατρός', 'hide-phone'], ['']];
  // -- a new drug: its dose, how it is taken, from (today) until; in an appointment (the one opened from, if any)
  const drug = el('input', { required: true, maxlength: 200, placeholder: 'π.χ. Amoxil' });
  const dose = el('input', { maxlength: 100, placeholder: '500 mg' });
  const how = el('input', { maxlength: 300, placeholder: '1 κάψουλα x3 μετά το φαγητό' });
  const from = el('input', { type: 'date', value: today() });
  const until = el('input', { type: 'date' });
  const appt = el('select', {}, el('option', { value: '' }, '—'),
    c.appts.filter((a) => a.status !== 'X').map((a) => el('option', { value: String(a.id) }, `${day(a.starts_at)} ${a.service_name}`)));
  appt.value = params.get('appt') || '';
  const note = el('input', { maxlength: 1000 });
  const form = el('form', { class: 'panel stack', hidden: true, onsubmit: async (ev) => {
    ev.preventDefault();
    try {
      await api(`clients/${c.id}/meds`, { drug: drug.value, dose: dose.value, how: how.value, start_on: from.value,
        end_on: until.value, appt_id: appt.value, note: note.value });
      toast('Η αγωγή γράφτηκε'); route();
    } catch (e) { fail(e); }
  } }, el('div', { class: 'grid2' }, el('label', {}, 'Φάρμακο', drug), el('label', {}, 'Δόση', dose),
    el('label', {}, 'Οδηγίες λήψης', how), el('label', {}, 'Ραντεβού', appt),
    el('label', {}, 'Από', from), el('label', {}, 'Έως (κενό: συνεχίζει)', until), el('label', {}, 'Σημείωση', note)),
  el('div', { class: 'buttons' }, el('button', { class: 'primary', type: 'submit' }, 'Καταχώριση'),
    el('button', { type: 'button', onclick: () => { form.hidden = true; } }, 'Άκυρο')));
  return el('section', { class: 'meds' }, el('h2', {}, 'Φαρμακευτική αγωγή'),
    now.length ? table(cols, now.map(row)) : el('p', { class: 'muted' }, 'Δεν λαμβάνει κάποιο φάρμακο (καταγεγραμμένο εδώ).'),
    el('div', { class: 'buttons' }, el('button', { type: 'button', onclick: () => { form.hidden = false; drug.focus(); } }, 'Νέα αγωγή')),
    form,
    past.length ? el('details', {}, el('summary', {}, `Ιστορικό αγωγής (${past.length})`), table(cols, past.map(row))) : null,
    el('p', { class: 'muted small' }, 'Καταγραφή του ιατρείου: δεν είναι συνταγή (ΗΔΙΚΑ) και δεν ελέγχει αλληλεπιδράσεις.'));
}

// -- the files of a client: uploaded in pieces, seen with a ticket, hidden ------------------------------------

const kindOf = (mime) => (mime === 'application/pdf' ? 'PDF' : mime.startsWith('video/') ? 'US' : mime.startsWith('image/') ? 'XRAY' : 'OTHER');
const mimeOf = (f) => f.type || (f.name.toLowerCase().endsWith('.dcm') ? 'application/dicom' : 'application/octet-stream');
const ICON = { XRAY: 'Ακτινογραφία', US: '▶ Υπέρηχος', PDF: 'PDF', IMG: 'Εικόνα', OTHER: 'Αρχείο' };
const isMine = (m) => !!session && m.created_by === session.username;

// one file up, in pieces (a piece lost: sent once more); its progress in bar, its words in msg
async function upload(c, L, f, kind, meta, bar, msg) {
  const nf = await api(`clients/${c.id}/files`, { kind, file_name: f.name, mime: mimeOf(f), bytes: f.size,
    appt_id: meta.appt, taken_on: meta.taken, note: meta.note });
  const chunk = nf.chunk || L.chunk || 4194304;
  for (let off = 0; off < f.size; off += chunk) {
    const piece = f.slice(off, Math.min(f.size, off + chunk));
    try {
      await api(`files/${nf.id}/chunk?offset=${off}`, undefined, piece);
    } catch (e) {
      if (e.status === 400 || e.status === 403 || e.status === 404) throw e;
      await new Promise((r) => setTimeout(r, 1500));
      await api(`files/${nf.id}/chunk?offset=${off}`, undefined, piece);
    }
    bar.value = Math.round(((off + piece.size) / f.size) * 100);
    msg.textContent = `${size(off + piece.size)} από ${size(f.size)}`;
  }
  msg.textContent = 'Έλεγχος…';
  await api(`files/${nf.id}/done`, {});
  msg.textContent = 'Ανέβηκε';
}

// the files of a client: added (many at once, dragged in), seen as a gallery, each opened with its comments
function filesPart(c, L, params) {
  const comments = {};
  for (const m of c.comments || []) (comments[m.file_id] = comments[m.file_id] || []).push(m);
  // -- the upload: the files chosen (or dragged in), each its kind; their appointment, day and note shared
  const pick = el('input', { type: 'file', multiple: true, accept: 'image/*,video/*,application/pdf,.dcm', hidden: true });
  const queue = [];
  const rows = el('div', { class: 'stack' });
  const appt = el('select', {}, el('option', { value: '' }, '—'),
    c.appts.filter((a) => a.status !== 'X').map((a) => el('option', { value: String(a.id) }, `${day(a.starts_at)} ${a.service_name}`)));
  appt.value = params.get('appt') || '';
  const taken = el('input', { type: 'date', value: today(), max: today() });
  const note = el('input', { placeholder: 'π.χ. θώρακας F/P' });
  const go = el('button', { class: 'primary', type: 'button', hidden: true }, 'Ανέβασμα');
  const add = (list) => {
    for (const f of list) {
      const kind = el('select', { 'aria-label': 'Είδος ' + f.name }, Object.entries(KIND).map(([k, t]) => el('option', { value: k }, t)));
      kind.value = kindOf(mimeOf(f));
      const bar = el('progress', { max: 100, value: 0 });
      const msg = el('span', { class: 'muted' }, size(f.size));
      const row = el('div', { class: 'qrow' }, el('b', {}, f.name), kind, bar, msg);
      queue.push({ f, kind, bar, msg, row });
      rows.append(row);
    }
    go.hidden = queue.length === 0;
    go.textContent = queue.length === 1 ? 'Ανέβασμα' : `Ανέβασμα (${queue.length})`;
  };
  pick.addEventListener('change', () => { add(pick.files); pick.value = ''; });
  const drop = el('div', { class: 'drop', tabindex: 0, role: 'button',
    onclick: () => pick.click(),
    onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick.click(); } },
    ondragover: (ev) => { ev.preventDefault(); drop.classList.add('on'); },
    ondragleave: () => drop.classList.remove('on'),
    ondrop: (ev) => { ev.preventDefault(); drop.classList.remove('on'); add(ev.dataTransfer.files); } },
  el('b', {}, 'Επισύναψη: '), 'σύρε εδώ ακτινογραφίες, βίντεο υπερήχων, PDF εξετάσεων, ή πάτα για να τα διαλέξεις');
  go.addEventListener('click', async () => {
    go.disabled = true;
    let ok = 0;
    for (const q of queue) {
      if (q.done) continue;
      q.kind.disabled = true;
      try {
        await upload(c, L, q.f, q.kind.value, { appt: appt.value, taken: taken.value, note: note.value }, q.bar, q.msg);
        q.done = true;
        ok += 1;
      } catch (e) { q.msg.textContent = e.message; q.msg.className = 'neg'; q.kind.disabled = false; }
    }
    go.disabled = false;
    if (queue.every((q) => q.done)) { toast(ok === 1 ? 'Το αρχείο ανέβηκε' : `Ανέβηκαν ${ok} αρχεία`); route(); }
  });
  const form = el('div', { class: 'panel stack' }, drop, pick, rows,
    el('div', { class: 'grid2' }, el('label', {}, 'Ραντεβού', appt), el('label', {}, 'Ημέρα εξέτασης', taken),
      el('label', {}, 'Σημείωση', note)),
    el('div', { class: 'buttons' }, go));

  // -- the gallery: a tile each (the preview of an image; else its kind), filtered by kind
  const kinds = [...new Set(c.files.map((x) => x.kind))];
  let only = '';
  const grid = el('div', { class: 'gallery' });
  const pics = {};
  const draw = () => {
    const shown = c.files.filter((x) => !only || x.kind === only);
    grid.replaceChildren(...(shown.length ? shown.map((x, k) => {
      const img = x.has_thumb === 'Y' ? el('img', { alt: '', loading: 'lazy' }) : null;
      if (img && pics[x.id]) img.src = pics[x.id];
      if (img) img.dataset.file = x.id;
      const n = (comments[x.id] || []).length;
      return el('button', { type: 'button', class: 'tile' + (x.status === 'H' ? ' x' : ''), title: x.file_name,
        onclick: () => viewer(c, shown, k, comments) },
      el('div', { class: 'pic k' + x.kind }, img || el('span', {}, ICON[x.kind] || x.kind)),
      el('div', { class: 'cap' }, el('b', {}, KIND[x.kind] || x.kind), ' ', day(x.taken_on || x.created_at),
        n ? el('span', { class: 'tag' }, `💬 ${n}`) : null, x.status === 'H' ? el('span', { class: 'tag sX' }, 'κρυμμένο') : null),
      el('div', { class: 'cap muted' }, x.file_name));
    }) : [el('p', { class: 'muted' }, 'Κανένα αρχείο ακόμα.')]));
  };
  const chips = kinds.length > 1 ? el('div', { class: 'buttons' }, ['', ...kinds].map((k) => el('button', {
    type: 'button', class: k === only ? 'on' : null,
    onclick: (ev) => { only = k; chips.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === ev.currentTarget)); draw(); },
  }, k ? KIND[k] : 'Όλα'))) : null;
  draw();
  if (c.files.some((x) => x.has_thumb === 'Y')) {
    api(`clients/${c.id}/thumbs`, {}).then((urls) => {
      Object.assign(pics, urls);
      grid.querySelectorAll('img[data-file]').forEach((i) => { i.src = urls[i.dataset.file] || ''; });
    }).catch(fail);
  }
  if (params.get('appt')) setTimeout(() => form.scrollIntoView({ block: 'center' }), 0);
  const compare = c.files.filter((x) => x.status === 'R').length > 1 ? el('button', { type: 'button', class: 'compare',
    onclick: () => { location.hash = `#/compare/${c.id}` + (only ? '?kinds=' + only : ''); } }, '⇆ Σύγκριση εξετάσεων') : null;
  return el('section', {}, el('h2', {}, `Αρχεία (${c.files.length}): ακτινογραφίες, υπέρηχοι, εξετάσεις`),
    form, el('div', { class: 'row between' }, chips || el('span'), compare), grid);
}

// the exam before this one, of its kind (the files: the newest first)
const dayOf = (x) => String(x.taken_on || x.created_at).slice(0, 10);
const byDay = (a, b) => (dayOf(a) < dayOf(b) ? -1 : dayOf(a) > dayOf(b) ? 1 : a.id - b.id);
function previousOf(files, x) {
  return files.filter((y) => y.kind === x.kind && y.status === 'R' && y.id !== x.id && byDay(y, x) < 0).sort(byDay).pop() || null;
}

// a file opened: its preview large; the one before and after (the arrows); its day and note; its comments
function viewer(c, list, at, comments) {
  let k = at;
  let changed = false;
  const body = el('div', { class: 'viewbox' });
  const d = dialog('', body, true);
  d.addEventListener('close', () => { if (changed) route(); });
  const head = d.querySelector('h2');
  const move = (n) => { if (k + n >= 0 && k + n < list.length) { k += n; draw(); } };
  d.addEventListener('keydown', (ev) => {
    if (ev.target.closest('input, textarea, select')) return;
    if (ev.key === 'ArrowLeft') move(-1);
    if (ev.key === 'ArrowRight') move(1);
  });
  async function draw() {
    const x = list[k];
    head.textContent = `${KIND[x.kind] || x.kind}: ${x.file_name}`;
    const pic = el('div', { class: 'viewer' }, el('span', { class: 'muted' }, 'Φόρτωση…'));
    const say = el('p', { class: 'neg', role: 'alert' });
    const nav = el('div', { class: 'buttons' },
      el('button', { type: 'button', disabled: k === 0, onclick: () => move(-1), 'aria-label': 'Προηγούμενο' }, '‹ Προηγούμενο'),
      el('span', { class: 'muted' }, `${k + 1} / ${list.length}`),
      el('button', { type: 'button', disabled: k === list.length - 1, onclick: () => move(1), 'aria-label': 'Επόμενο' }, 'Επόμενο ›'));
    const before = previousOf(c.files, x);
    if (before) nav.append(el('button', { type: 'button', onclick: () => { d.close(); location.hash = `#/compare/${c.id}?ids=${before.id},${x.id}`; } }, '⇆ Σύγκριση με την προηγούμενη'));
    const takenIn = el('input', { type: 'date', value: x.taken_on || '', max: today() });
    const noteIn = el('textarea', { rows: 2 }, x.note || '');
    const list2 = el('div', { class: 'comments' });
    const drawComments = () => {
      const ms = comments[x.id] || [];
      list2.replaceChildren(...(ms.length ? ms.map((m) => el('div', { class: 'comment' },
        el('div', { class: 'muted' }, `${m.created_by} · ${day(m.created_at)}`,
          isMine(m) && x.status === 'R' ? el('button', { type: 'button', class: 'link danger', onclick: async () => {
            if (!confirm('Να φύγει το σχόλιο; (μένει στη βάση, δεν φαίνεται)')) return;
            try { comments[x.id] = await api(`comments/${m.id}/drop`, {}); changed = true; drawComments(); } catch (e) { say.textContent = e.message; }
          } }, 'διαγραφή') : null),
        el('div', { class: 'body' }, m.body))) : [el('p', { class: 'muted' }, 'Κανένα σχόλιο.')]));
    };
    drawComments();
    const text = el('textarea', { rows: 3, placeholder: 'Σχόλιο για την εξέταση: ευρήματα, σύγκριση, οδηγίες…', maxlength: 2000 });
    body.replaceChildren(
      el('div', { class: 'stack' }, pic, nav),
      el('div', { class: 'stack side' },
        el('p', { class: 'muted' }, size(x.bytes), ' · ανέβηκε ', day(x.created_at), ' από ', x.created_by,
          x.appt_at ? ` · ραντεβού ${day(x.appt_at)}` : '', x.status === 'H' ? el('b', { class: 'neg' }, ` · κρυμμένο: ${x.hide_reason}`) : ''),
        el('label', {}, 'Ημέρα εξέτασης', takenIn), el('label', {}, 'Σημείωση', noteIn),
        el('div', { class: 'buttons' },
          el('button', { type: 'button', onclick: async () => {
            try {
              await api(`files/${x.id}/note`, { taken_on: takenIn.value, note: noteIn.value });
              x.taken_on = takenIn.value; x.note = noteIn.value; changed = true; toast('Αποθηκεύτηκε');
            } catch (e) { say.textContent = e.message; }
          } }, 'Αποθήκευση'),
          x.status === 'R' ? el('button', { type: 'button', class: 'danger', onclick: async () => {
            const reason = prompt('Γιατί κρύβεται το αρχείο; (μένει στη βάση, φαίνεται ποιος το έκρυψε)');
            if (reason === null) return;
            try { await api(`files/${x.id}/hide`, { reason }); x.status = 'H'; x.hide_reason = reason; changed = true; draw(); } catch (e) { say.textContent = e.message; }
          } }, 'Απόκρυψη') : null),
        el('h3', {}, 'Σχόλια'), list2,
        x.status === 'R' ? el('div', { class: 'stack' }, text, el('div', { class: 'buttons' }, el('button', { type: 'button', class: 'primary', onclick: async () => {
          if (!text.value.trim()) return;
          try { comments[x.id] = await api(`files/${x.id}/comments`, { body: text.value }); text.value = ''; changed = true; drawComments(); } catch (e) { say.textContent = e.message; }
        } }, 'Προσθήκη σχολίου'))) : null,
        say));
    try {
      const t = await api(`files/${x.id}/ticket`, {});
      if (list[k] !== x) return;                    // (moved on meanwhile)
      const m = x.mime || '';
      let view;
      if (/^image\/(png|jpeg|gif|webp|bmp)$/.test(m)) view = el('img', { src: t.url, alt: x.file_name });
      else if (/^video\//.test(m)) view = el('video', { src: t.url, controls: true, preload: 'metadata' });
      else if (m === 'application/pdf') view = el('iframe', { src: t.url, title: x.file_name });
      else view = el('p', {}, el('a', { href: t.url, download: x.file_name }, 'Λήψη του αρχείου'), ' (δεν ανοίγει στη σελίδα)');
      pic.replaceChildren(view);
      nav.append(el('a', { href: t.url, download: x.file_name }, 'Λήψη'));
    } catch (e) { pic.replaceChildren(el('p', { class: 'neg' }, e.message)); }
  }
  draw();
}

// -- the comparison: the exams chosen (of the kinds chosen) side by side, the oldest at the left; the images
// zoomed and moved together; under each its day, note and comments. At first: the latest and the one before it.

async function comparePage(params, live, id) {
  const c = await api('clients/' + id);
  if (!live()) return;
  if (!c.files) { show(el('h1', {}, 'Σύγκριση εξετάσεων'), el('p', { class: 'muted' }, 'Μόνο για τον ρόλο Ιατρός.')); return; }
  const files = c.files.filter((x) => x.status === 'R');
  const comments = {};
  for (const m of c.comments || []) (comments[m.file_id] = comments[m.file_id] || []).push(m);
  const allKinds = [...new Set(files.map((x) => x.kind))];
  let kinds = new Set((params.get('kinds') || '').split(',').filter((k) => allKinds.includes(k)));
  let chosen = (params.get('ids') || '').split(',').map(Number).filter((n) => files.some((x) => x.id === n));
  const latestPair = () => {
    const pool = files.filter((x) => !kinds.size || kinds.has(x.kind)).sort(byDay);
    const last = pool[pool.length - 1];
    const before = last ? previousOf(files, last) : null;
    return [before, last].filter(Boolean).map((x) => x.id);
  };
  if (!chosen.length) chosen = latestPair();
  if (!kinds.size) chosen.forEach((n) => kinds.add(files.find((x) => x.id === n).kind));
  if (!kinds.size) allKinds.forEach((k) => kinds.add(k));
  const tickets = {};
  const ticket = async (x) => (tickets[x.id] = tickets[x.id] || await api(`files/${x.id}/ticket`, {}));

  // -- the choice: the kinds (many), the exams of those kinds (each a box)
  const kindBox = el('div', { class: 'buttons' });
  const fileBox = el('div', { class: 'picks' });
  const zoom = el('input', { type: 'range', min: 100, max: 400, step: 25, value: 100, 'aria-label': 'Ζουμ' });
  const zoomTxt = el('span', { class: 'muted' }, '100%');
  const together = el('input', { type: 'checkbox', checked: true });
  const panes = el('div', { class: 'panes' });
  const remember = () => {
    const q = `ids=${chosen.join(',')}&kinds=${[...kinds].join(',')}`;
    history.replaceState(null, '', `#/compare/${c.id}?${q}`);
  };
  const drawChoice = () => {
    kindBox.replaceChildren(el('span', { class: 'muted' }, 'Είδη: '), ...allKinds.map((k) => el('button', {
      type: 'button', class: kinds.has(k) ? 'on' : null, 'aria-pressed': kinds.has(k) ? 'true' : 'false',
      onclick: () => {
        if (kinds.has(k) && kinds.size > 1) kinds.delete(k); else kinds.add(k);
        chosen = chosen.filter((n) => kinds.has(files.find((x) => x.id === n).kind));
        drawChoice(); drawPanes();
      } }, `${KIND[k] || k} (${files.filter((x) => x.kind === k).length})`)));
    const pool = files.filter((x) => kinds.has(x.kind)).sort(byDay).reverse();
    fileBox.replaceChildren(...pool.map((x) => el('label', { class: 'pick' + (chosen.includes(x.id) ? ' on' : '') },
      el('input', { type: 'checkbox', checked: chosen.includes(x.id), onchange: (ev) => {
        chosen = ev.target.checked ? [...chosen, x.id] : chosen.filter((n) => n !== x.id);
        drawChoice(); drawPanes();
      } }),
      el('span', {}, el('b', {}, day(dayOf(x))), ' ', KIND[x.kind] || x.kind,
        el('span', { class: 'muted' }, ' · ', x.file_name, x.note ? ' · ' + x.note : '')))));
  };

  // -- the exams side by side: the images in a frame each, zoomed (and moved) together
  let syncing = false;
  let marks = null;                                   // the differences found: {older, newer, regions, shift}
  const frames = () => [...panes.querySelectorAll('.frame.zoomable')];
  const follow = (src) => {
    if (!together.checked || syncing) return;
    syncing = true;
    const fx = src.scrollLeft / Math.max(1, src.scrollWidth - src.clientWidth);
    const fy = src.scrollTop / Math.max(1, src.scrollHeight - src.clientHeight);
    for (const f of frames()) {
      if (f === src) continue;
      f.scrollLeft = fx * (f.scrollWidth - f.clientWidth);
      f.scrollTop = fy * (f.scrollHeight - f.clientHeight);
    }
    requestAnimationFrame(() => { syncing = false; });
  };
  // (100%: all of it in the frame; more: wider than the frame, moved with the scrollbars, the others following)
  const sizeWraps = () => {
    for (const f of frames()) {
      const w = f.querySelector('.imgwrap');
      const i = w && w.querySelector('img');
      if (!i || !i.naturalWidth) continue;
      const ratio = i.naturalWidth / i.naturalHeight;
      const px = zoom.value === '100' ? Math.min(f.clientWidth, f.clientHeight * ratio) : f.clientWidth * zoom.value / 100;
      f.classList.toggle('fit', zoom.value === '100');
      w.style.setProperty('width', Math.max(1, Math.floor(px)) + 'px');
    }
  };
  const applyZoom = () => { zoomTxt.textContent = zoom.value + '%'; sizeWraps(); };
  zoom.addEventListener('input', applyZoom);
  new ResizeObserver(() => sizeWraps()).observe(panes);

  // -- the differences of two images (the oldest and the newest chosen): drawn on both, each a number; one chosen:
  // both zoomed on it. A help to the eye, not a diagnosis: the two must be of the same view (e.g. chest F)
  const diffBtn = el('button', { type: 'button', class: 'primary' }, '🔍 Διαφορές');
  const heatBox = el('input', { type: 'checkbox', checked: true });
  const heatLbl = el('label', { class: 'inline', hidden: true }, heatBox, ' χάρτης');
  const found = el('div', { class: 'buttons found', hidden: true });
  let wantImages = 0;                                 // (the images chosen: the button waits for all of them)
  const imagesReady = () => [...panes.querySelectorAll('.frame.zoomable img')].filter((i) => i.complete && i.naturalWidth).length;
  const markOf = (f) => f.closest('.pane').dataset.file;
  const drawMarks = () => {
    panes.querySelectorAll('.mark, canvas.heat').forEach((m) => m.remove());
    if (!marks) return;
    for (const f of frames()) {
      const id = Number(markOf(f));
      const side = id === marks.older ? 0 : id === marks.newer ? 1 : -1;
      if (side < 0) continue;
      const wrap = f.querySelector('.imgwrap');
      marks.regions.forEach((r, n) => {
        const x = r.x + (side ? marks.dx : 0);
        const y = r.y + (side ? marks.dy : 0);
        wrap.append(el('div', { class: 'mark', title: `Διαφορά ${n + 1}`, style: {
          left: (x * 100) + '%', top: (y * 100) + '%', width: (r.w * 100) + '%', height: (r.h * 100) + '%' } },
        el('span', {}, String(n + 1))));
      });
      if (side === 1 && heatBox.checked) {
        const cv = marks.heat;
        const c2 = el('canvas', { class: 'heat', width: cv.width, height: cv.height });
        c2.getContext('2d').drawImage(cv, 0, 0);
        wrap.append(c2);
      }
    }
  };
  heatBox.addEventListener('change', drawMarks);
  const focusOn = (r) => {
    const big = Math.max(r.w, r.h);
    zoom.value = String(Math.min(400, Math.max(150, Math.round(35 / big / 25) * 25)));
    applyZoom();
    syncing = true;
    for (const f of frames()) {
      const side = Number(markOf(f)) === marks.newer ? 1 : 0;
      const w = f.querySelector('.imgwrap');
      const cx = (r.x + r.w / 2 + (side ? marks.dx : 0)) * w.offsetWidth;
      const cy = (r.y + r.h / 2 + (side ? marks.dy : 0)) * w.offsetHeight;
      f.scrollLeft = cx - f.clientWidth / 2;
      f.scrollTop = cy - f.clientHeight / 2;
    }
    requestAnimationFrame(() => { syncing = false; });
  };
  diffBtn.addEventListener('click', () => {
    const imgs = [...panes.querySelectorAll('.frame.zoomable img')];
    if (imgs.length < 2 || imgs.some((i) => !i.complete || !i.naturalWidth)) { toast('Περίμενε να φορτώσουν οι εικόνες', true); return; }
    const a = imgs[0];
    const b = imgs[imgs.length - 1];                  // (the panes: the oldest first)
    const d = imageDiff(a, b);
    marks = { older: Number(markOf(a)), newer: Number(markOf(b)), ...d };
    heatLbl.hidden = false;
    found.hidden = false;
    const n = d.regions.length;
    found.replaceChildren(el('span', { class: 'muted' }, n === 0 ? 'Δεν βρέθηκε αισθητή διαφορά.'
      : n === 1 ? 'Βρέθηκε 1 περιοχή με διαφορά. Εστίαση: ' : `Βρέθηκαν ${n} περιοχές με διαφορά (η μεγαλύτερη πρώτη). Εστίαση: `),
    ...d.regions.map((r, n) => el('button', { type: 'button', class: 'num', onclick: () => focusOn(r) }, String(n + 1))),
    d.regions.length ? el('button', { type: 'button', onclick: () => { zoom.value = '100'; applyZoom(); } }, 'Όλη η εικόνα') : null,
    el('button', { type: 'button', onclick: () => { marks = null; drawMarks(); found.hidden = true; heatLbl.hidden = true; } }, 'Καθαρισμός'),
    el('span', { class: 'muted small' }, ' Βοήθημα για το μάτι, όχι διάγνωση. Οι δύο εικόνες πρέπει να είναι της ίδιας λήψης (π.χ. θώρακας F).'));
    drawMarks();
    if (d.regions.length) focusOn(d.regions[0]);
  });

  const pane = (x, k, list) => {
    const frame = el('div', { class: 'frame' }, el('span', { class: 'muted' }, 'Φόρτωση…'));
    frame.addEventListener('scroll', () => follow(frame));
    const first = list[0];
    const days = Math.round((new Date(dayOf(x)) - new Date(dayOf(first))) / 86400000);
    const ms = comments[x.id] || [];
    const list2 = el('div', { class: 'comments' }, ms.length ? ms.map((m) => el('div', { class: 'comment' },
      el('div', { class: 'muted' }, `${m.created_by} · ${day(m.created_at)}`), el('div', { class: 'body' }, m.body)))
      : el('p', { class: 'muted' }, 'Κανένα σχόλιο.'));
    const text = el('textarea', { rows: 2, maxlength: 2000, placeholder: 'Σχόλιο: π.χ. σε σύγκριση με την προηγούμενη…' });
    const say = el('p', { class: 'neg', role: 'alert' });
    ticket(x).then((t) => {
      const m = x.mime || '';
      let view;
      if (/^image\/(png|jpeg|gif|webp|bmp)$/.test(m)) {
        const img = el('img', { src: t.url, alt: x.file_name });
        img.addEventListener('load', () => { sizeWraps(); drawMarks(); diffBtn.disabled = imagesReady() < Math.max(2, wantImages); });
        view = el('div', { class: 'imgwrap' }, img);
        frame.classList.add('zoomable');
      } else if (/^video\//.test(m)) view = el('video', { src: t.url, controls: true, preload: 'metadata', muted: true });
      else if (m === 'application/pdf') view = el('iframe', { src: t.url, title: x.file_name });
      else view = el('p', {}, el('a', { href: t.url, download: x.file_name }, 'Λήψη του αρχείου'), ' (δεν ανοίγει στη σελίδα)');
      frame.replaceChildren(view);
      applyZoom();
    }).catch((e) => frame.replaceChildren(el('p', { class: 'neg' }, e.message)));
    return el('article', { class: 'pane panel', 'data-file': x.id },
      el('div', { class: 'phead' }, el('b', {}, day(dayOf(x))),
        el('span', { class: 'tag' }, k === list.length - 1 && list.length > 1 ? 'τρέχουσα' : k === 0 && list.length > 1 ? 'παλαιότερη' : KIND[x.kind] || x.kind),
        k > 0 ? el('span', { class: 'muted' }, `+${days} ημ.`) : null,
        el('button', { type: 'button', class: 'link', title: 'Βγάλ’ την από τη σύγκριση', onclick: () => {
          chosen = chosen.filter((n) => n !== x.id); remember(); drawChoice(); drawPanes();
        } }, '✕')),
      el('div', { class: 'muted small ellipsis' }, `${KIND[x.kind] || x.kind} · ${x.file_name}`),
      frame,
      x.note ? el('p', {}, x.note) : null,
      list2,
      el('div', { class: 'stack' }, text, el('div', { class: 'buttons' }, el('button', { type: 'button', onclick: async () => {
        if (!text.value.trim()) return;
        try { comments[x.id] = await api(`files/${x.id}/comments`, { body: text.value }); text.value = ''; drawPanes(); toast('Το σχόλιο γράφτηκε'); } catch (e) { say.textContent = e.message; }
      } }, 'Προσθήκη σχολίου')), say));
  };
  const play = el('button', { type: 'button', onclick: () => panes.querySelectorAll('video').forEach((v) => { v.currentTime = 0; v.play().catch(() => {}); }) },
    '▶ Παίξε τα βίντεο μαζί');
  const drawPanes = () => {
    remember();
    const list = chosen.map((n) => files.find((x) => x.id === n)).sort(byDay);
    play.hidden = list.filter((x) => /^video\//.test(x.mime || '')).length < 2;
    wantImages = list.filter((x) => /^image\/(png|jpeg|gif|webp|bmp)$/.test(x.mime || '')).length;
    diffBtn.hidden = wantImages < 2;
    diffBtn.disabled = true;
    if (marks && !(chosen.includes(marks.older) && chosen.includes(marks.newer))) { marks = null; found.hidden = true; heatLbl.hidden = true; }
    panes.className = 'panes n' + Math.min(list.length, 4);
    panes.replaceChildren(...(list.length ? list.map((x, k) => pane(x, k, list))
      : [el('p', { class: 'muted' }, 'Διάλεξε εξετάσεις από τη λίστα (συνήθως δύο: την τρέχουσα και την προηγούμενη).')]));
  };

  show(el('h1', {}, 'Σύγκριση εξετάσεων: ', fullName(c), ' ', el('a', { href: `#/client/${c.id}`, class: 'small' }, '‹ καρτέλα')),
    c.allergies ? el('div', { class: 'allergy on', role: 'alert' }, el('b', {}, 'Αλλεργίες: '), c.allergies) : null,
    files.length < 2 ? el('p', { class: 'muted' }, 'Χρειάζονται τουλάχιστον δύο εξετάσεις.') : null,
    el('div', { class: 'panel stack' }, kindBox,
      el('details', { open: chosen.length < 2 }, el('summary', {}, 'Εξετάσεις'), fileBox),
      el('div', { class: 'row' },
        el('button', { type: 'button', onclick: () => { chosen = latestPair(); drawChoice(); drawPanes(); } }, 'Τρέχουσα με την προηγούμενη'),
        diffBtn, heatLbl,
        el('label', { class: 'inline' }, 'Ζουμ ', zoom, zoomTxt),
        el('label', { class: 'inline' }, together, ' μαζί'),
        play),
      found),
    panes);
  drawChoice();
  drawPanes();
}

// the differences of two images, by their pixels (in the page: nothing leaves it): both made grey and small
// (S px wide), blurred, their brightness matched, the newer moved (up to 4%) to fit the older best; then where they
// differ more than the noise: the regions (each a box, its part of the image 0..1), the biggest first, and a map
function imageDiff(older, newer) {
  const S = 256;
  const W = S;
  const H = Math.max(16, Math.round(S * older.naturalHeight / older.naturalWidth));
  const grey = (img) => {
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, W, H);
    const px = g.getImageData(0, 0, W, H).data;
    const out = new Float32Array(W * H);
    for (let i = 0; i < out.length; i++) out[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    return out;
  };
  const blur = (a, r) => {                            // (a box blur, both ways, twice: near a Gaussian)
    let src = a;
    for (let pass = 0; pass < 2; pass++) {
      const t = new Float32Array(W * H);
      const o = new Float32Array(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          let s = 0; let n = 0;
          for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < W) { s += src[y * W + xx]; n++; } }
          t[y * W + x] = s / n;
        }
      }
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          let s = 0; let n = 0;
          for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < H) { s += t[yy * W + x]; n++; } }
          o[y * W + x] = s / n;
        }
      }
      src = o;
    }
    return src;
  };
  const stats = (a) => {
    let m = 0;
    for (const v of a) m += v;
    m /= a.length;
    let q = 0;
    for (const v of a) q += (v - m) * (v - m);
    return [m, Math.sqrt(q / a.length) || 1];
  };
  const A = blur(grey(older), 2);
  const B0 = blur(grey(newer), 2);
  // the shift of the newer that fits best, by their edges (the same whatever the brightness of each); each pixel
  // counts at most 0.5 (a real change, big, does not pull the fit to itself); no shift unless clearly better
  const edges = (a) => {
    const e = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        e[i] = Math.hypot(a[i + 1] - a[i - 1], a[i + W] - a[i - W]);
      }
    }
    const top = Float32Array.from(e).sort()[Math.floor(e.length * 0.95)] || 1;
    return e.map((v) => Math.min(1, v / top));
  };
  const EA = edges(A);
  const EB = edges(B0);
  const M = Math.round(W * 0.04);
  const cost = (sx, sy) => {
    let s = 0;
    for (let y = M; y < H - M; y += 2) for (let x = M; x < W - M; x += 2) s += Math.min(0.5, Math.abs(EA[y * W + x] - EB[(y + sy) * W + x + sx]));
    return s;
  };
  const still = cost(0, 0);
  let best = still * 0.97; let dx = 0; let dy = 0;
  for (let sy = -M; sy <= M; sy++) {
    for (let sx = -M; sx <= M; sx++) {
      if (!sx && !sy) continue;
      const c0 = cost(sx, sy);
      if (c0 < best) { best = c0; dx = sx; dy = sy; }
    }
  }
  // the brightness of the newer fitted to the older (a line: gain, offset), again and again without the pixels that
  // differ most: what changed does not change the fit
  const at = (x, y) => { const xx = x + dx; const yy = y + dy; return xx >= 0 && xx < W && yy >= 0 && yy < H ? B0[yy * W + xx] : NaN; };
  let gain = 1; let off = 0;
  for (let round = 0; round < 4; round++) {
    let n = 0; let sb = 0; let sa = 0; let sbb = 0; let sab = 0;
    const lim = round ? 25 : Infinity;
    for (let y = 0; y < H; y += 2) {
      for (let x = 0; x < W; x += 2) {
        const b = at(x, y);
        if (Number.isNaN(b)) continue;
        const a = A[y * W + x];
        if (Math.abs(a - (gain * b + off)) > lim) continue;
        n++; sb += b; sa += a; sbb += b * b; sab += a * b;
      }
    }
    const v = n * sbb - sb * sb;
    if (n < 16 || v <= 0) break;
    gain = (n * sab - sa * sb) / v;
    off = (sa - gain * sb) / n;
  }
  const D0 = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const b = at(x, y);
      D0[y * W + x] = Number.isNaN(b) ? 0 : Math.abs(A[y * W + x] - (gain * b + off));
    }
  }
  const D = blur(D0, 3);
  const [md, sd] = stats(D);
  const T = Math.max(md + 2.5 * sd, 12);
  // the regions: what is over T, joined (4 neighbours); the small ones (noise) left out
  const seen = new Uint8Array(W * H);
  const regions = [];
  const minArea = Math.max(12, W * H * 0.002);
  for (let i = 0; i < W * H; i++) {
    if (seen[i] || D[i] < T) continue;
    const stack = [i];
    seen[i] = 1;
    let x0 = W; let y0 = H; let x1 = 0; let y1 = 0; let area = 0; let score = 0;
    while (stack.length) {
      const j = stack.pop();
      const x = j % W; const y = (j - x) / W;
      area++; score += D[j] - T;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const k of [j - 1, j + 1, j - W, j + W]) {
        if (k < 0 || k >= W * H || seen[k] || D[k] < T) continue;
        if ((k === j - 1 && x === 0) || (k === j + 1 && x === W - 1)) continue;
        seen[k] = 1;
        stack.push(k);
      }
    }
    if (area < minArea) continue;
    const pad = 4;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
    regions.push({ x: x0 / W, y: y0 / H, w: (x1 - x0 + 1) / W, h: (y1 - y0 + 1) / H, score });
  }
  regions.sort((a, b) => b.score - a.score);
  // the map: red where they differ, stronger where more (on the newer: moved back by the shift)
  const heat = document.createElement('canvas');
  heat.width = W; heat.height = H;
  const hg = heat.getContext('2d');
  const im = hg.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const xx = x - dx; const yy = y - dy;
      const v = xx >= 0 && xx < W && yy >= 0 && yy < H ? D[yy * W + xx] : 0;
      const a = Math.max(0, Math.min(1, (v - T * 0.6) / (T * 1.4)));
      const o = (y * W + x) * 4;
      im.data[o] = 255; im.data[o + 1] = 40; im.data[o + 2] = 40; im.data[o + 3] = Math.round(a * 150);
    }
  }
  hg.putImageData(im, 0, 0);
  return { regions: regions.slice(0, 6), dx: dx / W, dy: dy / H, heat };
}

// -- the setup (an admin): doctors and rooms with their hours, services, days off, settings ------------------

const hoursText = (rows) => rows.map((h) => `${clock(h.min_from)}-${clock(h.min_to)}`).join(' ');
function parseHours(s) {
  const out = [];
  for (const part of s.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/.exec(part);
    if (!m) throw new Error(`«${part}»: γράψε ώρες σαν 09:00-14:00 17:00-20:00`);
    out.push([toMin(m[1]), toMin(m[2])]);
  }
  return out;
}

async function setupPage(params, live) {
  const S = await api('setup');
  if (!live()) return;
  const save = (path, body, text) => async () => {
    try { await api(path, body()); toast(text || 'Αποθηκεύτηκε'); lists = null; route(); } catch (e) { fail(e); }
  };
  const resRow = (r) => {
    const name = el('input', { value: r.name || '', 'aria-label': 'Όνομα' });
    const kind = el('select', { 'aria-label': 'Είδος' }, Object.entries(RKIND).map(([k, t]) => el('option', { value: k }, t)));
    kind.value = r.kind || 'D';
    const user = el('input', { value: r.username || '', class: 'w9', 'aria-label': 'Χρήστης' });
    const color = el('input', { type: 'color', value: r.color || '#1f6feb', 'aria-label': 'Χρώμα' });
    const act = el('input', { type: 'checkbox', checked: r.active !== 'N', 'aria-label': 'Ενεργός' });
    const hrs = [1, 2, 3, 4, 5, 6, 7].map((dw) => el('input', { 'aria-label': DAYS[dw], placeholder: '—',
      value: hoursText(S.hours.filter((h) => h.resource_id === r.id && h.dow === dw)) }));
    return el('tr', {}, el('td', {}, name), el('td', {}, kind), el('td', {}, user), el('td', {}, color), el('td', {}, act),
      r.id ? hrs.map((h) => el('td', { class: 'hours' }, h)) : el('td', { colspan: 7, class: 'muted' }, 'οι ώρες μετά την αποθήκευση'),
      el('td', {}, el('button', { type: 'button', class: 'primary', onclick: async () => {
        try {
          const out = await api('resources', { id: r.id, name: name.value, kind: kind.value, username: user.value, color: color.value, active: act.checked ? 'Y' : 'N' });
          if (r.id) {
            const list = [];
            hrs.forEach((h, k) => parseHours(h.value).forEach(([a, b]) => list.push({ dow: k + 1, from: a, to: b })));
            await api(`resources/${out.id}/hours`, list);
          }
          toast('Αποθηκεύτηκε'); lists = null; route();
        } catch (e) { fail(e); }
      } }, 'Αποθήκευση')));
  };
  const svcRow = (s) => {
    const name = el('input', { value: s.name || '', 'aria-label': 'Όνομα' });
    const mins = el('input', { type: 'number', min: 5, max: 600, step: 5, value: s.minutes || 30, class: 'w6', 'aria-label': 'Λεπτά' });
    const price = el('input', { type: 'number', min: 0, step: '0.01', value: s.price ?? '', class: 'w6', 'aria-label': 'Τιμή' });
    const color = el('input', { type: 'color', value: s.color || '#2e7d32', 'aria-label': 'Χρώμα' });
    const act = el('input', { type: 'checkbox', checked: s.active !== 'N', 'aria-label': 'Ενεργή' });
    return el('tr', {}, el('td', {}, name), el('td', {}, mins), el('td', {}, price), el('td', {}, color), el('td', {}, act),
      el('td', {}, el('button', { type: 'button', class: 'primary', onclick: save('services', () => ({ id: s.id, name: name.value,
        minutes: mins.value, price: price.value === '' ? null : price.value, color: color.value, active: act.checked ? 'Y' : 'N' })) }, 'Αποθήκευση')));
  };
  const offRes = el('select', {}, el('option', { value: '' }, 'Όλοι (το ιατρείο κλειστό)'), options(S.resources, 'id', (r) => r.name));
  const offFrom = el('input', { type: 'date', value: today() });
  const offTo = el('input', { type: 'date', value: today() });
  const offWhy = el('input', { placeholder: 'π.χ. άδεια, αργία' });
  const sets = S.settings.filter((s) => !REMIND_KEYS.includes(s.name))
    .map((s) => [s.name, el('input', { value: s.value || '', class: 'w9', 'aria-label': s.name })]);
  const SETTING = { SLOT_MIN: 'Βήμα του ημερολογίου (λεπτά)', MAX_FILE_MB: 'Μέγιστο αρχείο (MB)', UPLOAD_HOURS: 'Ημιτελή ανεβάσματα: σβήνονται μετά από (ώρες)' };
  show(el('h1', {}, 'Ρυθμίσεις'),
    el('h2', {}, 'Ιατροί, αίθουσες, μηχανήματα και οι ώρες τους'),
    el('p', { class: 'muted' }, 'Οι ώρες ανά ημέρα, π.χ. 09:00-14:00 17:00-20:00 · κενό: κλειστό.'),
    table([['Όνομα'], ['Είδος'], ['Χρήστης'], ['Χρώμα'], ['Ενεργός'], ...[1, 2, 3, 4, 5, 6, 7].map((dw) => [DAYS[dw].slice(0, 3)]), ['']],
      [...S.resources.map(resRow), resRow({})]),
    el('h2', {}, 'Υπηρεσίες'),
    table([['Όνομα'], ['Λεπτά'], ['Τιμή €'], ['Χρώμα'], ['Ενεργή'], ['']], [...S.services.map(svcRow), svcRow({})]),
    el('h2', {}, 'Ημέρες κλειστά'),
    el('div', { class: 'panel row' }, el('label', {}, 'Ποιος', offRes), el('label', {}, 'Από', offFrom), el('label', {}, 'Έως', offTo),
      el('label', {}, 'Λόγος', offWhy), el('button', { type: 'button', class: 'primary', onclick: save('off', () => ({ resource_id: offRes.value,
        from: offFrom.value, to: offTo.value, reason: offWhy.value })) }, 'Προσθήκη')),
    table([['Ποιος'], ['Από'], ['Έως'], ['Λόγος'], ['']], S.off.map((o) => el('tr', {},
      el('td', {}, o.resource_name || 'Όλοι'), el('td', {}, day(o.day_from)), el('td', {}, day(o.day_to)), el('td', {}, o.reason || ''),
      el('td', {}, el('button', { type: 'button', class: 'danger', onclick: save(`off/${o.id}/drop`, () => ({}), 'Αφαιρέθηκε') }, 'Αφαίρεση'))))),
    el('h2', {}, 'Γενικά'),
    el('div', { class: 'panel row' }, sets.map(([n, i]) => el('label', {}, SETTING[n] || n, i)),
      el('button', { type: 'button', class: 'primary', onclick: save('settings', () => Object.fromEntries(sets.map(([n, i]) => [n, i.value]))) }, 'Αποθήκευση')),
    await remindPart(S.settings, save));
}

// -- the reminders: the day before, by SMS (a phone of the practice: SMS Gateway for Android) and email -------

const REMIND_KEYS = ['REMIND_ON', 'REMIND_HOUR', 'REMIND_CLINIC', 'REMIND_PHONE', 'REMIND_TEXT', 'SMS_URL', 'SMS_USER',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USER', 'SMTP_FROM'];
async function remindPart(settings, save) {
  const st = await api('reminders');
  const v = Object.fromEntries(settings.map((s) => [s.name, s.value || '']));
  const inp = (name, label, attrs) => [name, el('label', {}, label, el('input', Object.assign({ name, value: v[name] || '', class: 'w14' }, attrs || {})))];
  const on = el('input', { type: 'checkbox', name: 'REMIND_ON', checked: v.REMIND_ON === 'Y' });
  const sec = el('select', { name: 'SMTP_SECURITY' }, ['STARTTLS', 'SSL', 'NONE'].map((x) => el('option', { value: x }, x)));
  sec.value = v.SMTP_SECURITY || 'STARTTLS';
  const text = el('textarea', { name: 'REMIND_TEXT', rows: 2, placeholder: '{clinic}: υπενθύμιση του ραντεβού σας {day} {date} στις {time} ({service}, {resource}). Για αλλαγή ή ακύρωση: {phone}' }, v.REMIND_TEXT || '');
  const fields = [inp('REMIND_HOUR', 'Από ποια ώρα της προηγούμενης μέρας', { type: 'number', min: 0, max: 23, class: 'w6' }),
    inp('REMIND_CLINIC', 'Όνομα του ιατρείου'), inp('REMIND_PHONE', 'Τηλέφωνο για αλλαγές', { type: 'tel' }),
    inp('SMS_URL', 'SMS: το κινητό (http://…:8080)', { placeholder: 'http://192.168.178.50:8080' }), inp('SMS_USER', 'SMS: χρήστης'),
    inp('SMTP_HOST', 'Email: server (SMTP)', { placeholder: 'smtp.gmail.com' }), inp('SMTP_PORT', 'Θύρα', { type: 'number', class: 'w6' }),
    inp('SMTP_USER', 'Email: χρήστης'), inp('SMTP_FROM', 'Email: αποστολέας', { type: 'email' })];
  const body = () => Object.assign({ REMIND_ON: on.checked ? 'Y' : 'N', SMTP_SECURITY: sec.value, REMIND_TEXT: text.value },
    Object.fromEntries(fields.map(([n, l]) => [n, l.querySelector('input').value])));
  const ch = el('select', {}, el('option', { value: 'SMS' }, 'SMS'), el('option', { value: 'EMAIL' }, 'Email'));
  const to = el('input', { class: 'w14', placeholder: 'κινητό ή email', 'aria-label': 'Σε' });
  const pw = (ok) => (ok ? 'ναι' : 'όχι (το Secret rv-remind)');
  return el('section', { class: 'reminders' },
    el('h2', {}, 'Υπενθυμίσεις ραντεβού'),
    el('p', { class: 'muted' }, 'Την προηγούμενη μέρα, μόνο σε όσους πελάτες συμφώνησαν (η καρτέλα τους). SMS από ένα κινητό Android του ιατρείου ',
      'με την εφαρμογή «SMS Gateway for Android» (Local server)· email από έναν λογαριασμό email. Οι κωδικοί δεν γράφονται εδώ: ',
      `κωδικός SMS ${pw(st.sms_password)}, κωδικός email ${pw(st.smtp_password)}.`),
    el('div', { class: 'panel stack' },
      el('label', { class: 'row' }, el('span', {}, on, ' Στέλνονται υπενθυμίσεις')),
      el('div', { class: 'grid2' }, fields.map(([, l]) => l), el('label', {}, 'Ασφάλεια email', sec)),
      el('label', {}, 'Το κείμενο (κενό: το βασικό· {name} {day} {date} {time} {service} {resource} {clinic} {phone})', text),
      el('div', { class: 'buttons' }, el('button', { type: 'button', class: 'primary', onclick: save('settings', body) }, 'Αποθήκευση'),
        el('button', { type: 'button', onclick: async () => {
          try { const r = await api('reminders/run', {}); toast(`Στάλθηκαν ${r.sent}, απέτυχαν ${r.failed}`, r.failed > 0); } catch (e) { fail(e); }
        } }, 'Αποστολή τώρα'))),
    el('div', { class: 'panel row' }, el('label', {}, 'Δοκιμή', ch), to, el('button', { type: 'button', onclick: async () => {
      try { await api('reminders/test', { channel: ch.value, to: to.value }); toast('Στάλθηκε'); } catch (e) { fail(e); }
    } }, 'Δοκιμαστικό μήνυμα')));
}

const RSTATE = { P: 'Στέλνεται', S: 'Στάλθηκε', F: 'Απέτυχε' };
const hmOf = (iso) => (String(iso).includes('T') ? hm(iso) : '00:00');
async function remindersPage(params, live) {
  const from = params.get('from') || addDays(today(), -7);
  const to = params.get('to') || today();
  const r = await api(`reminders?from=${from}&to=${to}`);
  if (!live()) return;
  const f = el('input', { type: 'date', value: from });
  const t = el('input', { type: 'date', value: to });
  show(el('h1', {}, 'Υπενθυμίσεις'),
    el('p', { class: 'muted' }, r.on ? `Στέλνονται: ${[r.sms ? 'SMS' : null, r.email ? 'email' : null].filter(Boolean).join(', ') || 'κανένας τρόπος ακόμα (Ρυθμίσεις)'}.`
      : 'Δεν στέλνονται (Ρυθμίσεις → Υπενθυμίσεις).'),
    el('form', { class: 'panel row', onsubmit: (ev) => { ev.preventDefault(); location.hash = `#/reminders?from=${f.value}&to=${t.value}`; } },
      el('label', {}, 'Από', f), el('label', {}, 'Έως', t), el('button', { type: 'submit' }, 'Εμφάνιση')),
    table([['Πότε'], ['Πελάτης'], ['Ραντεβού'], ['Τρόπος'], ['Σε', 'hide-phone'], ['Κατάσταση']], r.rows.map((x) => el('tr', { class: x.status === 'F' ? 'x' : null },
      el('td', {}, day(x.taken_at), ' ', hmOf(x.taken_at)), el('td', {}, el('a', { href: '#/client/' + x.client_id }, `${x.last_name} ${x.first_name}`)),
      el('td', {}, day(x.starts_at), ' ', hmOf(x.starts_at), ' · ', x.resource_name), el('td', {}, x.channel === 'SMS' ? 'SMS' : 'email'),
      el('td', { class: 'hide-phone' }, x.sent_to), el('td', {}, RSTATE[x.status] || x.status, x.tries > 1 ? ` (${x.tries}η φορά)` : '',
        x.error ? el('div', { class: 'neg small' }, x.error) : null)))));
}

// -- the users (an admin): who of the bank's users may come here, with which role ---------------------------

async function usersPage(params, live) {
  const rows = await api('users');
  if (!live()) return;
  const row = (u) => {
    const name = el('input', { value: u.username || '', readonly: !!u.username, class: 'w9', 'aria-label': 'Χρήστης' });
    const full = el('input', { value: u.full_name || '', 'aria-label': 'Ονοματεπώνυμο' });
    const role = el('select', { 'aria-label': 'Ρόλος' }, ROLES.map((r) => el('option', { value: r }, ROLE[r])));
    role.value = u.role || 'DESK';
    const act = el('input', { type: 'checkbox', checked: u.active !== 'N', 'aria-label': 'Ενεργός' });
    return el('tr', {}, el('td', {}, name), el('td', {}, full), el('td', {}, role), el('td', {}, act),
      el('td', { class: 'hide-phone' }, day(u.last_login)),
      el('td', {}, el('button', { type: 'button', class: 'primary', onclick: async () => {
        try { await api('users', { username: name.value, full_name: full.value, role: role.value, active: act.checked ? 'Y' : 'N' }); toast('Αποθηκεύτηκε'); route(); } catch (e) { fail(e); }
      } }, 'Αποθήκευση')));
  };
  show(el('h1', {}, 'Χρήστες'),
    el('p', { class: 'muted' }, 'Οι χρήστες είναι του bank (ο κωδικός τους ελέγχεται εκεί). Εδώ: ποιος μπαίνει και με ποιον ρόλο. ',
      'Γραμματεία: πελάτες και ραντεβού · Ιατρός: και τα αρχεία (ακτινογραφίες, υπέρηχοι, εξετάσεις) · Διαχειριστής: και οι ρυθμίσεις.'),
    table([['Χρήστης'], ['Ονοματεπώνυμο'], ['Ρόλος'], ['Ενεργός'], ['Τελευταία είσοδος', 'hide-phone'], ['']], [...rows.map(row), row({})]));
}

// -- the router ----------------------------------------------------------------------------------------------

const PAGES = {
  diary: diaryPage,
  clients: (p, live) => (may('DESK') ? clientsPage(p, live) : (location.hash = '#/diary')),
  client: (p, live, id) => clientPage(p, live, id),
  compare: (p, live, id) => comparePage(p, live, id),
  setup: setupPage,
  reminders: (p, live) => (may('DESK') ? remindersPage(p, live) : (location.hash = '#/diary')),
  users: usersPage,
};

let routeGen = 0;
async function route() {
  const gen = ++routeGen;
  const hash = location.hash || '#/diary';
  frame(hash);
  document.querySelectorAll('dialog').forEach((d) => d.close());
  if (!session) { loginPage(); return; }
  const [path, qs] = hash.slice(2).split('?');
  const [name, id] = path.split('/');
  const page = PAGES[name];
  if (!page) { location.hash = '#/diary'; return; }
  try { await page(new URLSearchParams(qs || ''), () => gen === routeGen, id); } catch (e) { fail(e); }
}

$('#logout').addEventListener('click', () => logout(true));
window.addEventListener('hashchange', route);
route();
