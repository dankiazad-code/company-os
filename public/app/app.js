'use strict';
// Oberfläche der Handy-App: Aufgaben, Scannen, Eintragen, Suchen, Zeiten. Daten und Warteschlange liegen in store.js, Kamera in scan.js.
(function () {
const { S, kv, api } = CosStore, st = CosStore;
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtD = d => { if (!d) return ''; const x = new Date(/^\d{4}-\d\d-\d\d$/.test(d) ? d + 'T12:00' : d); return isNaN(x) ? '' : x.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }); };
const fmtT = d => new Date(d).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const hm = ms => { const m = Math.max(0, Math.floor(ms / 60e3)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
const unit = (n, l) => `${n} ${l.unit === 'Karton' && +n !== 1 ? 'Kartons' : l.unit}`;
const qty = (l, base) => { const u = Math.floor(base / l.per_unit), r = base % l.per_unit; return [u || !r ? unit(u, l) : '', r ? `${r} ${l.base_unit}` : ''].filter(Boolean).join(' + '); };
const owner = () => ['owner', 'admin'].includes(S.home && S.home.role);
const sortCode = (a, b) => a.from_code.localeCompare(b.from_code, 'de', { numeric: true }) || a.pos - b.pos;

const P = {
  home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>', search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>', scan: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 8v8M12 8v8M16 8v8"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>', more: '<path d="M4 7h16M4 12h16M4 17h16"/>', team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6M16 5a3.5 3.5 0 010 6.5M18 14.5c2.3.8 3.5 2.7 3.5 5.5"/>',
  back: '<path d="M14.5 5l-7 7 7 7"/>', next: '<path d="M9 5l7 7-7 7"/>', mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.500a6.5 6.5 0 0013 0M12 18v3"/>', cart: '<path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 016 0v2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-5 4-7 8-7s8 2 8 7"/>', note: '<path d="M5 4h14v16H5zM8.5 9h7M8.5 13h7"/>', photo: '<path d="M4 7h4l1.5-2.500h5L16 7h4v12H4z"/><circle cx="12" cy="13" r="3.5"/>', chat: '<path d="M4 5h16v11H10l-4 4v-4H4z"/>', send: '<path d="M4 12l16-8-6 16-3-6z"/>', count: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 16.500h7M16.500 13v7"/>',
  cloud: '<path d="M7 18h10a4 4 0 00.5-8 6 6 0 00-11.5 1.500A3.5 3.5 0 007 18z"/>',
};
const ic = n => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;
const row = (href, title, sub = '', tag = '') => `<a class="row" href="${href}"><div><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>${tag}${ic('next')}</a>`;
const list = rows => (rows.length ? `<div class="list">${rows.join('')}</div>` : '');
const field = (label, name, attr = '', hint = '') => `<label for="f-${name}">${label}${hint ? ` <span class="muted">${hint}</span>` : ''}</label><input id="f-${name}" name="${name}" ${attr}>`;
const err = '<p class="err" role="alert"></p>';

let toastT;
function toast(t, ms = 3800) { const el = $('#toast'); el.innerHTML = `<div>${esc(t)}</div>`; clearTimeout(toastT); toastT = setTimeout(() => { el.innerHTML = ''; }, ms); }
// Rückfrage als Blatt von unten: liefert den Wert des gedrückten Knopfs oder null
let sheetEnd = null;
function sheet(html, onOpen) {
  if (sheetEnd) sheetEnd(null);
  return new Promise(ok => {
    const box = $('#sheet'), before = document.activeElement;
    box.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`;
    const end = sheetEnd = v => { sheetEnd = null; box.innerHTML = ''; box.onclick = null; if (before && before.isConnected) before.focus({ preventScroll: true }); ok(v); };
    box.onclick = e => { const b = e.target.closest('[data-v]'); if (e.target === box) end(null); else if (b) end(b.dataset.v); };
    $('.sheet').focus();
    if (onOpen) onOpen($('.sheet'), end);
  });
}
const ask = (title, text, yes = 'Ja', no = 'Abbrechen', danger = false) => sheet(`<h1>${esc(title)}</h1><p class="muted">${esc(text)}</p><div class="btns"><button class="btn" data-v="">${esc(no)}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-v="1">${esc(yes)}</button></div>`).then(Boolean);

// ---------- Rahmen und Navigation ----------
let view = null, seq = 0;
const go = h => { if (location.hash === h) draw(); else location.hash = h; };
function back() { if (history.length > 1 && drawn > 1) history.back(); else go('#start'); }
let drawn = 0;

const TABS = () => [['start', 'Start', 'home'], ['suche', 'Suche', 'search'], ['scan', 'Scannen', 'scan'], ['zeit', 'Zeit', 'clock'], window.CosTeam ? ['team', 'Team', 'team'] : ['mehr', 'Mehr', 'more']];
function chrome() {
  if (!$('main')) $('#root').innerHTML = '<header class="top"></header><div id="bars"></div><main tabindex="-1"></main><nav class="nav" aria-label="Hauptmenü"></nav>';
  const tab = view.tab || view.name, sub = !TABS().some(t => t[0] === view.name) && view.name !== 'mehr';
  $('.top').innerHTML = `${sub || (window.CosTeam && view.name === 'mehr') ? `<button class="icon" type="button" data-a="back" aria-label="Zurück">${ic('back')}</button>` : ''}<div><h1>${esc(view.title)}</h1><small>${esc(view.sub || S.home.company.name)}</small></div>
    ${Voice.on() ? `<button class="icon ${Voice.live ? 'on' : ''}" type="button" data-a="mic" aria-pressed="${Voice.live}" aria-label="Sprachbefehle">${ic('mic')}</button>` : ''}${window.CosTeam && !sub && view.name !== 'mehr' ? `<a class="icon" href="#mehr" aria-label="Mehr">${ic('more')}</a>` : ''}`;
  $('.nav').innerHTML = TABS().map(([id, t, i]) => `<a href="#${id}" class="${id === tab ? 'on' : ''} ${id === 'scan' ? 'scan-btn' : ''}" ${id === tab ? 'aria-current="page"' : ''}><span>${ic(i)}</span>${t}</a>`).join('');
  bars();
}
function bars() {
  const el = $('#bars'); if (!el || !S.home) return;
  const wait = st.pending().length, bad = S.queue.filter(q => st.mine(q) && q.error).length, out = [];
  if (S.needLogin) out.push('<button class="bar crit" type="button" data-a="login">Du bist abgemeldet. Deine Eingaben bleiben auf dem Handy. Tippen zum Anmelden.</button>');
  if (bad) out.push(`<a class="bar crit" href="#warteschlange">${bad === 1 ? 'Eine Buchung wurde' : bad + ' Buchungen wurden'} nicht angenommen. Bitte ansehen.</a>`);
  if (!S.online) out.push(`<a class="bar" href="#warteschlange">Kein Internet. ${wait ? `${wait} ${wait === 1 ? 'Eingabe wartet' : 'Eingaben warten'} auf dem Handy.` : 'Eingaben werden gespeichert und später gesendet.'}</a>`);
  else if (wait) out.push(`<a class="bar" href="#warteschlange">${wait === 1 ? 'Eine Eingabe wird' : wait + ' Eingaben werden'} gesendet …</a>`);
  if (Voice.live) out.push(`<div class="bar voice" role="status">${esc(Voice.text || 'Ich höre zu. Sag „Hilfe“ für alle Befehle.')}</div>`);
  el.innerHTML = out.join('');
}
async function draw() {
  const my = ++seq;
  CosScan.close(); if (sheetEnd) sheetEnd(null);
  if (!S.home) return loginView();
  const [name, ...args] = (location.hash.slice(1) || 'start').split('/').map(decodeURIComponent);
  if (name === 'scan') { history.replaceState(null, '', view ? '#' + view.path : '#start'); if (!view) await draw(); return openScan(); }
  const make = V[name] || V.start, prev = view, path = location.hash.slice(1) || 'start';
  let v;
  if (!$('main')) $('#root').innerHTML = '<p class="boot">Wird geladen …</p>';
  const slow = setTimeout(() => { if (my === seq && $('main')) $('main').innerHTML = '<p class="muted">Wird geladen …</p>'; }, 250);
  try { v = await make(...args); }
  catch (e) { if (!e.status && !e.offline) console.error(e); v = { title: 'Nicht verfügbar', html: `<div class="card warn"><p>${esc(e.message)}</p></div><div class="btns"><button class="btn" data-a="back">Zurück</button><button class="btn primary" data-a="again">Noch einmal</button></div>` }; }
  clearTimeout(slow);
  if (my !== seq) return;
  view = { on: {}, ...v, name: V[name] ? name : 'start', path }; drawn++;
  chrome();
  const main = $('main'); main.innerHTML = v.html;
  if (v.mount) v.mount(main);
  if (!prev || prev.path !== path) { scrollTo(0, 0); main.focus({ preventScroll: true }); }
}
// Neuer Stand im Hintergrund: Übersichten neu zeichnen, angefangene Formulare nie
S.onchange = () => { if (!S.home) return; if (!view) return; bars(); if (view.live && !sheetEnd && !CosScan.active) softDraw(); };
let softT; function softDraw() { clearTimeout(softT); softT = setTimeout(async () => { if (!view || !view.live) return; const my = seq, v = await V[view.name](...view.path.split('/').slice(1)); if (my === seq && !sheetEnd) { Object.assign(view, v); $('main').innerHTML = v.html; if (v.mount) v.mount($('main')); } }, 60); }

const common = {
  back, again: () => draw(), login: () => { view = null; loginView(true); }, mic: () => Voice.toggle(),
  clock: el => clock(el.dataset.v),
  img: el => sheet(`<img class="shot" alt="${esc(el.dataset.alt)}" src="/api/app/photos/${esc(el.dataset.id)}"><p style="margin-top:10px">${esc(el.dataset.alt)}</p><div class="btns"><button class="btn danger" data-v="del">Löschen</button><button class="btn" data-v="">Schließen</button></div>`).then(async v => {
    if (v !== 'del' || !await ask('Foto löschen?', 'Das Foto ist danach endgültig weg.', 'Löschen', 'Behalten', true)) return;
    try { toast((await api('DELETE', '/api/app/photos/' + el.dataset.id)).message); draw(); } catch (e) { toast(e.message); }
  }),
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]'); if (!el || el.closest('#sheet')) return;
  const fn = (view && view.on[el.dataset.a]) || common[el.dataset.a]; if (fn) fn(el);
});
document.addEventListener('submit', async e => {
  const f = e.target; if (!f.dataset.f) return;
  e.preventDefault();
  const btn = $('button.primary', f), er = $('.err', f), fn = f.handler || view.on[f.dataset.f];
  if (btn.disabled) return;
  btn.disabled = true; if (er) er.textContent = '';
  try { await fn(Object.fromEntries(new FormData(f)), f); }
  catch (x) { if (!x.status && !x.offline) console.warn(x.message); if (er) { er.textContent = x.message; er.scrollIntoView({ block: 'nearest' }); } else toast(x.message); }
  finally { btn.disabled = false; }
});
addEventListener('hashchange', draw);

// Buchen und melden, ob es beim Server ist oder noch auf dem Handy wartet
async function book(type, body, label) {
  const r = await st.book(type, body, label);
  toast(r.queued ? `Gespeichert: ${label}. Wird gesendet, sobald Internet da ist.` : r.message);
  return r;
}

// ---------- Anmeldung ----------
function loginView(again) {
  const need = S.me && !again && !S.needLogin;
  const first = need && S.me.user.mustChangePw, choose = need && !first && !S.home;
  $('#root').innerHTML = `<div class="login"><img class="logo" src="/app/icon-192.png" alt="">
    ${first ? `<h1>Eigenes Passwort festlegen</h1><form data-f="x">${field('Startpasswort', 'current', 'type="password" autocomplete="current-password" required')}${field('Neues Passwort', 'next', 'type="password" autocomplete="new-password" minlength="10" required', 'mindestens 10 Zeichen')}${err}<div class="btns"><button class="btn primary big">Speichern</button></div></form>`
    : choose ? `<h1>Firma wählen</h1>${list(S.me.companies.map(c => `<button class="row" type="button" data-co="${esc(c.id)}"><div><b>${esc(c.name)}</b></div>${ic('next')}</button>`)) || '<p class="muted">Dein Zugang gehört noch zu keiner Firma. Bitte im Büro melden.</p>'}<div class="btns"><button class="btn" type="button" data-out>Abmelden</button></div>`
    : `<h1>Anmelden</h1><p class="muted">Mit denselben Zugangsdaten wie im Büro.</p><form data-f="x">${field('E-Mail', 'email', 'type="email" autocomplete="username" inputmode="email" required')}${field('Passwort', 'password', 'type="password" autocomplete="current-password" required')}<div id="totp" hidden>${field('Bestätigungscode', 'totp', 'inputmode="numeric" autocomplete="one-time-code" maxlength="6"', 'aus der Authenticator-App')}</div>${err}<div class="btns"><button class="btn primary big">Anmelden</button></div></form>`}</div>`;
  const done = async () => { await st.login(); view = null; if (S.home && !S.me.user.mustChangePw && S.me.companyId) { loadTeam(); await draw(); } else { S.home = null; loginView(); } };
  const form = $('.login form');
  if (form) form.handler = first
    ? async f => { await api('POST', '/api/me/password', f); toast('Passwort gespeichert.'); await done(); }
    : async f => {
      const r = await api('POST', '/api/auth/login', f).catch(e => { throw e.offline ? new Error('Zum Anmelden brauchst du Internet.') : e; });
      if (r.needTotp) { $('#totp').hidden = false; form.totp.required = true; form.totp.focus(); return; }
      await done();
    };
  $$('[data-co]').forEach(b => { b.onclick = () => api('POST', '/api/session/company', { companyId: b.dataset.co }).then(done).catch(e => toast(e.message)); });
  if ($('[data-out]')) $('[data-out]').onclick = logout;
}
async function logout() {
  const n = S.queue.length;
  if (n && !await ask('Noch nicht alles gesendet', `${n} ${n === 1 ? 'Eingabe ist' : 'Eingaben sind'} nur auf diesem Handy. Beim Abmelden gehen sie verloren.`, 'Trotzdem abmelden', 'Angemeldet bleiben', true)) return;
  try { if (S.home) await Push.off(true); await api('POST', '/api/auth/logout'); } catch (e) { if (e.offline) return toast('Zum Abmelden brauchst du Internet.'); }
  Voice.stop(); await st.wipe(); localStorage.removeItem('cos-filter'); location.hash = ''; view = null; loginView();
}

// ---------- Bausteine ----------
const STEP = { zuteilen: ['Ware zuteilen', 'lager'], packen: ['Packen', 'lager'], lieferschein: ['Lieferschein erstellen', 'lager'], uebergeben: ['An Fahrer übergeben', 'lager'], zustellen: ['Zustellung bestätigen', 'lager'], klaeren: ['Abweichung klären', 'buero'], fertig: ['Zugestellt', 'buero'] };
// ---------- Meine Tour ----------
const clockMin = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
const today = () => new Date().toLocaleDateString('sv-SE');
const tourDay = d => (d === today() ? 'Heute' : new Date(d + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }));
const halte = n => (n === 1 ? 'ein Halt' : `${n} Halte`);
const packs = n => (n === 1 ? '1 Packstück' : `${n} Packstücke`);
const tourRows = ts => (ts.length ? `<h2>${ts.length === 1 ? 'Meine Tour' : 'Meine Touren'}</h2>${list(ts.map(t => { const rest = t.stops.filter(s => !s.done); return row('#tour/' + t.id, t.state === 'fertig' ? `${tourDay(t.day)}: fertig` : `${tourDay(t.day)}: ${t.state === 'unterwegs' ? 'noch ' : ''}${halte(rest.length)}`, [t.no, t.vehicle, t.state === 'unterwegs' && rest[0] ? `als Nächstes ${rest[0].customer}` : t.state === 'freigegeben' ? `Abfahrt ${clockMin(t.start_min)} Uhr` : ''].filter(Boolean).join(' · ')); }))}` : '');
const myTour = id => { const t = st.home().tours.find(x => x.id === id); if (!t) throw new Error('Diese Tour ist nicht mehr für dich freigegeben.'); return t; };

function clockCard(t) {
  const now = Date.now(), work = t.workedMs + (t.state === 'arbeit' ? now - t.loaded : 0);
  const info = { arbeit: `Eingestempelt seit ${t.since && fmtT(t.since)}`, pause: `Pause seit ${t.since && fmtT(t.since)}`, frei: work > 60e3 ? 'Ausgestempelt' : 'Nicht eingestempelt' }[t.state];
  if (t.forgotten) return `<div class="card warn"><b>Gehen vergessen?</b><p>Seit ${fmtD(t.forgotten.started_at)}, ${fmtT(t.forgotten.started_at)} Uhr läuft die Zeit noch.</p><div class="btns"><a class="btn primary" href="#zeit-eintrag/${t.forgotten.id}/${encodeURIComponent(t.forgotten.started_at)}">Ende nachtragen</a></div></div>`;
  const b = (v, l, p) => `<button class="btn ${p ? 'primary' : ''}" type="button" data-a="clock" data-v="${v}">${l}</button>`;
  return `<div class="card ${t.state === 'arbeit' ? 'good' : t.state === 'pause' ? 'warn' : ''}"><div class="clock"><span>${info}</span><b class="num" data-worked>${hm(work)}</b></div><div class="btns">${t.state === 'arbeit' ? b('pause', 'Pause') + b('out', 'Gehen', 1) : t.state === 'pause' ? b('in', 'Pause beenden', 1) + b('out', 'Gehen') : b('in', 'Kommen', 1)}</div></div>`;
}
async function clock(action) {
  const label = { in: 'Kommen', pause: 'Pause', out: 'Gehen' }[action];
  try { await book('clock', { action }, label); } catch (e) { toast(e.message, 6000); }
}
setInterval(() => { const el = $('[data-worked]'), h = el && S.home && st.home(); if (h && h.time.state === 'arbeit') el.textContent = hm(h.time.workedMs + Date.now() - h.time.loaded); }, 15000);

const photoGrid = ps => (ps.length ? `<div class="photos">${ps.map(p => `<button type="button" data-a="img" data-id="${esc(p.id)}" data-alt="${esc([{ schaden: 'Schaden', beleg: 'Beleg', lieferung: 'Lieferung', sonstiges: 'Foto' }[p.kind], p.dn_no || p.customer || p.sku, p.note, p.by, fmtD(p.created_at)].filter(Boolean).join(' · '))}"><img loading="lazy" alt="" src="/api/app/photos/${esc(p.id)}">${p.kind === 'schaden' ? '<span class="tag bad">Schaden</span>' : ''}</button>`).join('')}</div>` : '');
// Fotofeld in einem Formular; f.shot enthält danach das verkleinerte Bild
const photoField = (label = 'Foto aufnehmen') => `<label class="btn" style="margin-top:14px">${ic('photo')}<span>${label}</span><input type="file" accept="image/*" capture="environment" hidden data-photo></label><img class="shot" hidden alt="Aufgenommenes Foto">`;
function mountPhoto(root) {
  $$('[data-photo]', root).forEach(i => { i.onchange = async () => {
    const f = i.form, img = $('.shot', f); if (!i.files[0]) return;
    try { f.shot = await CosScan.shrink(i.files[0]); img.src = f.shot; img.hidden = false; $('span', i.parentElement).textContent = 'Neues Foto aufnehmen'; } catch (e) { toast(e.message); }
    i.value = '';
  }; });
}
const sigField = label => `<label>${label}</label><canvas class="sig" aria-label="${label}"></canvas><div class="btns" style="margin-top:8px"><button class="btn" type="button" data-a="sigClear">Unterschrift löschen</button></div>`;
const mountSig = root => $$('.sig', root).forEach(CosScan.signature);
const sigClear = () => $('.sig').clear();

// ---------- Scannen ----------
const openScan = () => CosScan.open({ title: 'Scannen', onCode: async code => {
  const stamp = /\/app\/#stempeln\/([\w-]{10,60})$/.exec(code); if (stamp) { go('#stempeln/' + stamp[1]); return { close: true, good: true }; }
  const r = await st.scan(code);
  if (r.type === 'unknown') { CosScan.beep(false); go('#code/' + encodeURIComponent(r.code)); return { close: true, quiet: true }; }
  if (r.type === 'po') go(r.status === 'offen' ? '#eingang/' + r.id : '#start');
  else go(`#${{ article: 'artikel', location: 'platz', order: 'auftrag', customer: 'kunde' }[r.type]}/${r.id}${r.type === 'article' && (r.batch || r.best_before) ? `/${encodeURIComponent(r.batch || '')}/${r.best_before || ''}` : ''}`);
  if (r.type === 'po' && r.status !== 'offen') toast('Diese Bestellung ist schon gebucht.');
  return { close: true, good: true };
} });
const scanInto = (title, fn) => CosScan.open({ title, onCode: fn });

// ---------- Ansichten ----------
const V = {
  start() {
    const h = st.home(), filter = localStorage.getItem('cos-filter') || 'alles', lager = filter !== 'buero', buero = filter !== 'lager';
    const by = k => h.orders.filter(o => o.step === k);
    const orders = k => { const a = by(k); return a.length ? `<h2>${STEP[k][0]} (${a.length})</h2>${list(a.map(o => row('#auftrag/' + o.id, o.customer, `${o.no} vom ${fmtD(o.date)}`)))}` : ''; };
    const L = lager ? (h.receive.length ? `<h2>Wareneingang (${h.receive.length})</h2>${list(h.receive.map(p => row('#eingang/' + p.id, `${unit(p.qty_units, p)} ${p.name}`, [p.supplier, p.no, p.expected && 'erwartet ' + fmtD(p.expected)].filter(Boolean).join(' · '))))}` : '') + ['packen', 'lieferschein', 'uebergeben', 'zustellen', 'zuteilen'].map(orders).join('') : '';
    const B = buero ? orders('klaeren') + (h.drafts.length ? `<h2>Angebote freigeben (${h.drafts.length})</h2>${list(h.drafts.map(d => row('#angebot/' + d.id, d.customer, `${d.no} · ${eur(d.gross)}`)))}` : '')
      + (h.leads.length ? `<h2>Neue Anfragen (${h.leads.length})</h2>${list(h.leads.map(l => row('#kunde/' + l.id, l.name, `${l.source || ''} · ${fmtD(l.created_at)}`)))}` : '') + orders('fertig') : '';
    return { title: 'Hallo ' + (h.user.name.includes('@') ? '' : h.user.name.split(' ')[0]), live: true,
      html: clockCard(h.time) + tourRows(h.tours) + `<div class="quick"><a href="#neuer-auftrag">${ic('cart')}Auftrag</a><a href="#neuer-kunde">${ic('user')}Kunde</a><a href="#notiz">${ic('note')}Notiz</a><a href="#foto">${ic('photo')}Foto</a><a href="#zaehlen">${ic('count')}Zählen</a><a href="#chat">${ic('chat')}Chat${h.chat && h.chat.unread ? `<span class="badge" aria-label="${h.chat.unread} ungelesen">${h.chat.unread > 99 ? '99+' : h.chat.unread}</span>` : ''}</a></div>
        <div class="seg" role="group" aria-label="Aufgaben filtern">${[['alles', 'Alles'], ['lager', 'Lager'], ['buero', 'Büro']].map(([k, t]) => `<button type="button" data-a="filter" data-v="${k}" aria-pressed="${k === filter}">${t}</button>`).join('')}</div>${L + B || '<div class="card" style="margin-top:14px"><b>Alles erledigt</b><p class="muted">Gerade gibt es hier keine offenen Aufgaben.</p></div>'}`,
      on: { filter: el => { localStorage.setItem('cos-filter', el.dataset.v); softDraw(); } } };
  },

  suche(q0 = '') {
    return { title: 'Suche', html: `<form data-f="q" role="search"><input name="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Kunde, Artikel oder Auftrag" aria-label="Suchen" value="${esc(q0)}"><button class="primary" hidden></button></form><div id="hits" aria-live="polite" style="margin-top:14px"><p class="muted">Mindestens zwei Zeichen eingeben.</p></div>`,
      mount(root) {
        const i = $('input', root), out = $('#hits', root); let t, n = 0;
        const run = async () => {
          const q = i.value.trim(), my = ++n; if (q.length < 2) { out.innerHTML = '<p class="muted">Mindestens zwei Zeichen eingeben.</p>'; return; }
          history.replaceState(null, '', '#suche/' + encodeURIComponent(q)); view.path = 'suche/' + encodeURIComponent(q);
          let r;
          try { r = await api('GET', '/api/app/search?q=' + encodeURIComponent(q)); }
          catch (e) { // ohne Internet im gespeicherten Stand suchen
            if (!e.offline) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
            const has = (...x) => x.some(y => String(y || '').toLowerCase().includes(q.toLowerCase()));
            r = { off: true, customers: [], articles: S.home.articles.filter(a => has(a.sku, a.name)).slice(0, 20), orders: S.home.orders.filter(o => has(o.no, o.customer)).slice(0, 20) };
          }
          if (my !== n) return;
          const part = (h, rows) => (rows.length ? `<h2>${h}</h2>${list(rows)}` : '');
          out.innerHTML = (r.off ? '<p class="muted">Ohne Internet: nur Artikel und offene Aufträge.</p>' : '') + (part('Kunden', r.customers.map(c => row('#kunde/' + c.id, c.name, [c.no, c.city].filter(Boolean).join(' · ')))) + part('Artikel', r.articles.map(a => row('#artikel/' + a.id, a.name, a.sku))) + part('Aufträge', r.orders.map(o => row('#auftrag/' + o.id, o.customer, [o.no, o.status].filter(Boolean).join(' · ')))) || '<p class="muted">Nichts gefunden.</p>');
        };
        i.oninput = () => { clearTimeout(t); t = setTimeout(run, 250); };
        view.on.q = async () => { i.blur(); await run(); };
        if (q0) run(); else i.focus();
      } };
  },

  async artikel(id, batch, bb) {
    const a = await st.article(id), sum = a.lots.reduce((n, l) => n + l.qty, 0);
    return { title: a.name, sub: a.sku, html: `
      ${batch || bb ? `<div class="card good"><b>Gescannt</b><p>${[batch && 'Charge ' + esc(batch), bb && 'haltbar bis ' + fmtD(bb)].filter(Boolean).join(' · ')}</p></div>` : ''}
      <div class="card"><p class="muted">Bestand${a.stale ? ' (letzter Stand auf dem Handy)' : ''}</p><p class="stock num">${esc(qty(a, sum))}</p><p class="muted small">1 ${esc(a.unit)} = ${a.per_unit} ${esc(a.base_unit)}</p></div>
      ${a.purchaseOrders.map(p => `<a class="btn primary big" style="margin-bottom:12px" href="#eingang/${p.id}${batch || bb ? `/${encodeURIComponent(batch || '')}/${bb || ''}` : ''}">Wareneingang buchen (${esc(unit(p.qty_units, a))}, ${esc(p.supplier)})</a>`).join('')}
      <h2>Lagerplätze</h2>${list(a.lots.map(l => row('#platz/' + l.location_id, l.code, [l.batch && 'Charge ' + l.batch, l.best_before && 'MHD ' + fmtD(l.best_before)].filter(Boolean).join(' · '), `<span class="tag ${l.expired ? 'bad' : ''}">${l.expired ? 'abgelaufen · ' : ''}${esc(qty(a, l.qty))}</span>`))) || '<p class="muted">Kein Bestand.</p>'}
      <h2>Barcodes</h2>${list(a.barcodes.map(c => `<div class="row"><div><b class="num">${esc(c)}</b></div><button class="btn danger" type="button" data-a="rm" data-c="${esc(c)}">Entfernen</button></div>`))}
      <div class="btns"><button class="btn" type="button" data-a="add">Barcode hinterlegen</button><a class="btn" href="#foto/artikel/${a.id}">Schaden melden</a></div>`,
      on: {
        add: () => scanInto(`Barcode für ${a.sku}`, async code => { const r = await book('barcode', { article_id: a.id, code }, `Barcode zu ${a.sku}`); draw(); return { close: true, good: true, text: r.message }; }),
        rm: async el => { if (await ask('Barcode entfernen?', `${el.dataset.c} gehört danach zu keinem Artikel mehr.`, 'Entfernen', 'Behalten', true)) { try { toast((await api('DELETE', `/api/app/articles/${a.id}/barcodes/${encodeURIComponent(el.dataset.c)}`)).message); draw(); } catch (e) { toast(e.message); } } },
      } };
  },

  async platz(id) {
    const l = await st.place(id);
    return { title: l.code, sub: l.name, html: `${l.stale ? '<p class="muted">Letzter Stand auf dem Handy</p>' : ''}<h2>Hier liegt</h2>${list(l.lots.map(x => row('#artikel/' + x.article_id, x.name, [x.sku, x.batch && 'Charge ' + x.batch, x.best_before && 'MHD ' + fmtD(x.best_before)].filter(Boolean).join(' · '), `<span class="tag ${x.expired ? 'bad' : ''}">${esc(qty(x, x.qty))}</span>`))) || '<div class="card"><p>Der Platz ist leer.</p></div>'}<div class="btns">${X.wayLink(id)}</div>` };
  },

  code(code) {
    const h = S.home;
    return { title: 'Unbekannter Code', sub: code, html: `<div class="card warn"><b class="num">${esc(code)}</b><p>Zu diesem Code gibt es noch nichts. Gehört er zu einem Artikel, kannst du ihn jetzt zuordnen. Danach wird er immer erkannt.</p></div>
      <form data-f="set"><label for="f-article_id">Artikel</label><select id="f-article_id" name="article_id" required><option value="">Bitte wählen</option>${h.articles.map(a => `<option value="${a.id}">${esc(a.name)} (${esc(a.sku)})</option>`).join('')}</select>${err}<div class="btns"><a class="btn" href="#scan">Neu scannen</a><button class="btn primary">Zuordnen</button></div></form>`,
      on: { set: async f => { await book('barcode', { article_id: f.article_id, code }, 'Barcode zuordnen'); go('#artikel/' + f.article_id); } } };
  },

  eingang(id, batch = '', bb = '') {
    const h = st.home(), p = h.receive.find(x => x.id === id);
    if (!p) return { title: 'Wareneingang', html: '<div class="card good"><b>Schon gebucht</b><p>Diese Lieferung ist erledigt.</p></div><div class="btns"><a class="btn primary" href="#start">Zum Start</a></div>' };
    const a = h.articles.find(x => x.id === p.article_id), locs = h.locations.filter(l => l.kind === 'lager');
    return { title: 'Wareneingang', sub: `${p.no} · ${p.supplier}`, html: `<div class="card"><b>${esc(p.name)}</b><p class="muted">${esc(p.sku)} · bestellt ${esc(unit(p.qty_units, p))}</p></div>
      <button class="btn big" type="button" data-a="scan">${ic('scan')}Karton scannen und prüfen</button>
      <form data-f="ok">
      ${field(`Gezählte Menge in ${p.unit === 'Karton' ? 'Kartons' : esc(p.unit)}`, 'qty_units', 'inputmode="numeric" pattern="[0-9]*" required autocomplete="off"', 'bitte wirklich zählen')}${X.photoBtn('Per Foto zählen')}
      <label for="f-location_id">Lagerplatz</label><div class="with-btn"><select id="f-location_id" name="location_id" required>${locs.length > 1 ? '<option value="">Bitte wählen</option>' : ''}${locs.map(l => `<option value="${l.id}">${esc(l.code)}${l.name ? ' · ' + esc(l.name) : ''}</option>`).join('')}</select><button class="btn" type="button" data-a="loc" aria-label="Lagerplatz scannen">${ic('scan')}</button></div>
      <div class="two"><div>${field('Charge', 'batch', `value="${esc(batch)}" autocomplete="off" autocapitalize="characters" ${a.track_batch ? 'required' : ''}`)}</div><div>${field('Haltbar bis', 'best_before', `type="date" value="${esc(bb)}" ${a.track_batch ? 'required' : ''}`)}</div></div>
      ${field('Lieferschein-Nr. des Lieferanten', 'supplier_doc', 'autocomplete="off"', 'falls vorhanden')}${field('Bemerkung', 'note', 'autocomplete="off"', 'freiwillig')}
      ${err}<div class="btns"><button class="btn primary big">Eingang buchen</button></div></form><p style="margin-top:14px"><a href="#foto/artikel/${a.id}">Ware beschädigt? Foto machen</a></p>`,
      mount: root => X.mountCount(root, a, n => { $('[name=qty_units]').value = n; toast(`${n} eingetragen. Bitte mit der Ware vergleichen.`); }),
      on: {
        scan: () => scanInto('Karton scannen', async code => {
          const r = await st.scan(code), f = $('form[data-f=ok]');
          if (r.type === 'unknown') return { good: false, text: 'Dieser Barcode ist noch keinem Artikel zugeordnet.' };
          if (r.type !== 'article' || r.id !== a.id) return { good: false, text: `Falsche Ware: erwartet wird ${p.name}.` };
          if (r.batch) f.batch.value = r.batch; if (r.best_before) f.best_before.value = r.best_before;
          toast(`Richtige Ware${r.batch ? `, Charge ${r.batch}` : ''}.`); return { close: true, good: true };
        }),
        loc: () => scanInto('Lagerplatz scannen', async code => { const r = await st.scan(code), l = r.type === 'location' && locs.find(x => x.id === r.id); if (!l) return { good: false, text: 'Das ist kein Lagerplatz für Ware.' }; $('[name=location_id]').value = l.id; toast('Lagerplatz ' + l.code); return { close: true, good: true }; }),
        ok: async f => {
          const n = Number(f.qty_units); if (!Number.isInteger(n) || n < 1) throw new Error('Bitte die gezählte Menge als ganze Zahl eingeben.');
          if (n !== p.qty_units && !await ask('Menge weicht ab', `Bestellt waren ${p.qty_units}, gezählt hast du ${n}. Das Büro sieht die Abweichung.`, 'So buchen', 'Noch mal zählen')) return;
          await book('receive', { ...f, po_id: p.id, qty_units: n }, `Wareneingang ${p.no}, ${unit(n, p)}`); go('#start');
        },
      } };
  },

  async auftrag(id) {
    const o = await st.order(id), d = o.dn, cu = o.customer, stock = o.lines.some(l => l.article_id);
    const step = !stock ? '' : !o.pick ? 'zuteilen' : o.pick.status === 'offen' ? 'packen' : !d ? 'lieferschein' : !d.handed_at ? 'uebergeben' : !d.delivered_at ? 'zustellen' : d.deviation === 'offen' ? 'klaeren' : 'fertig';
    const act = o.status !== 'in Arbeit' ? '' : { zuteilen: '<button class="btn primary big" type="button" data-a="alloc">Ware zuteilen</button>', packen: `<a class="btn primary big" href="#packen/${id}">Jetzt packen</a>`, lieferschein: '<button class="btn primary big" type="button" data-a="dn">Lieferschein erstellen</button>', uebergeben: `<a class="btn primary big" href="#uebergabe/${id}">An Fahrer übergeben</a>`, zustellen: `<a class="btn primary big" href="#zustellung/${id}">Zustellung bestätigen</a>`, klaeren: `<a class="btn primary big" href="#klaeren/${id}">Abweichung klären</a>` }[step] || '';
    const map = [cu.street, [cu.zip, cu.city].filter(Boolean).join(' ')].filter(Boolean).join(', '), dl = [];
    if (d) { dl.push(['Lieferschein', d.no || 'Nummer folgt', '']); if (d.driver) dl.push(['Fahrer', d.driver]); if (d.tour) dl.push(['Tour', d.tour]); if (d.handed_at) dl.push(['Übergeben', `${fmtD(d.handed_at)}, ${fmtT(d.handed_at)}`]); if (d.delivered_at) dl.push(['Zugestellt', `${fmtD(d.delivered_at)}, ${fmtT(d.delivered_at)}`], ['Angenommen von', d.received_by]); for (const s of d.signatures || []) dl.push(['Unterschrift', `${s.role === 'fahrer' ? 'Fahrer' : 'Empfänger'} ${s.name}`]); }
    return { title: cu.name, sub: o.no, live: true, html: `${step ? `<p style="margin-bottom:12px"><span class="tag ${step === 'fertig' ? 'good' : step === 'klaeren' ? 'bad' : ''}">${o.status === 'in Arbeit' ? STEP[step][0] : esc(o.status)}</span></p>` : ''}${act}
      <h2>Positionen</h2>${list(o.lines.map(l => { const t = l.service || l.name || ''; return `<div class="row"><div><b>${esc(t)}</b></div><span class="num">${esc(unit(Number(l.qty), l)).replace('.', ',')}</span></div>`; }))}
      <h2>Kunde</h2><div class="card"><p>${esc(map) || 'Keine Adresse'}</p>${o.ship_hint ? `<p class="pre">${esc(o.ship_hint)}</p>` : ''}<div class="btns">${cu.phone ? `<a class="btn" href="tel:${esc(cu.phone.replace(/[^\d+]/g, ''))}">Anrufen</a>` : ''}${map ? `<a class="btn" target="_blank" rel="noreferrer" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(map)}">Karte</a>` : ''}<a class="btn" href="#kunde/${cu.id}">Kunde</a></div></div>
      ${dl.length ? `<h2>Versand</h2><div class="card"><dl class="kv">${dl.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>${d.deviation_note ? `<p class="pre" style="margin-top:10px">${esc(d.deviation_note)}</p>` : ''}${d.id ? `<div class="btns"><a class="btn" target="_blank" href="/lager/ls/${d.id}">Lieferschein ansehen</a></div>` : ''}</div>` : ''}
      ${o.photos.length ? `<h2>Fotos</h2>${photoGrid(o.photos)}` : ''}${d && d.id ? `<div class="btns"><a class="btn" href="#foto/auftrag/${id}">Foto hinzufügen</a></div>` : ''}`,
      on: {
        alloc: async el => {
          const to = S.home.locations.filter(l => l.kind === 'versand'); let loc = to[0] && to[0].id;
          if (to.length > 1) loc = await sheet(`<h1>Wo soll die Ware bereitstehen?</h1>${list(to.map(l => `<button class="row" data-v="${l.id}"><div><b>${esc(l.code)}</b><small>${esc(l.name)}</small></div></button>`))}`);
          if (!loc && to.length) return;
          if (!S.online) return toast('Zum Zuteilen brauchst du Internet, damit niemand dieselbe Ware nimmt.');
          el.disabled = true; try { await book('allocate', { order_id: id, to_loc: loc }, `Ware zuteilen für ${o.no}`); } catch (e) { toast(e.message, 7000); } draw();
        },
        dn: async el => { el.disabled = true; try { await book('deliveryNote', { order_id: id }, `Lieferschein zu ${o.no}`); } catch (e) { toast(e.message, 7000); } draw(); },
      } };
  },

  async packen(id) {
    const o = await st.order(id);
    if (!o.pick || o.pick.status !== 'offen') { history.replaceState(null, '', '#auftrag/' + id); const v = await V.auftrag(id); view = null; setTimeout(draw); return v; }
    const lines = o.pick.lines.sort(sortCode), key = 'pack:' + o.pick.id, saved = new Set(await kv.get(key) || []), cells = await kv.get(key + ':ort') || {};
    // Mit Lagerplan: zuerst der kürzeste Weg ab dem Feld, auf dem man beim letzten Halt stand, darunter das Gepackte
    let way = null, last = null;
    const plan = () => { const packed = [...saved].map(x => lines.find(l => l.id === x)).filter(Boolean).reverse(), rest = lines.filter(l => !saved.has(l.id)); last = packed[0] ? packed[0].from_loc : null; way = X.way(rest, last, o.pick.to_loc, packed[0] && cells[packed[0].id]); if (way) lines.splice(0, lines.length, ...rest.sort(way.sort), ...packed); };
    const open = () => lines.filter(l => !saved.has(l.id)), save = () => kv.set(key, [...saved]);
    const cards = () => { const now = open()[0]; return lines.map(l => `<div class="pick ${saved.has(l.id) ? 'done' : l === now ? 'now' : ''}"><div class="pick-head"><span class="loc">${esc(l.from_code)}</span><span class="qty">${esc(unit(l.qty_units, l))}</span></div><p><b>${esc(l.name)}</b><br><span class="muted">${esc([l.sku, l.batch && 'Charge ' + l.batch, l.best_before && 'MHD ' + fmtD(l.best_before)].filter(Boolean).join(' · '))}</span></p><div class="btns"><button class="btn" type="button" data-a="tick" data-id="${l.id}">${saved.has(l.id) ? 'Doch nicht gepackt' : 'Gepackt'}</button></div></div>`).join(''); };
    const show = () => { plan(); $('#way').innerHTML = way ? X.wayCard(way, last) : ''; $('#lines').innerHTML = cards(); $('#rest').textContent = open().length ? `Noch ${open().length} von ${lines.length}` : 'Alles gepackt'; $('#fin').hidden = open().length > 0; $('#sc').hidden = !open().length; };
    const done = async l => { const c = way && way.cellOf(l.from_loc); if (c) { cells[l.id] = c; await kv.set(key + ':ort', cells); } saved.add(l.id); await save(); show(); };
    const finish = async () => { await book('pick', { order_id: id, line_ids: lines.map(l => l.id) }, `${o.no} gepackt`); await kv.del(key); await kv.del(key + ':ort'); go('#auftrag/' + id); };
    const sayLine = l => `Platz ${l.from_code.split('').join(' ')}. ${unit(l.qty_units, l)} ${l.name}${l.batch ? `. Charge ${l.batch.split('').join(' ')}` : ''}.`;
    // Prüft einen gescannten Karton gegen die Packliste: Artikel, dann Charge
    const check = async code => {
      const r = await st.scan(code);
      if (r.type === 'location') { const l = open().find(x => x.from_loc === r.id); return l ? { good: true, text: `Richtiger Platz. Nimm ${unit(l.qty_units, l)} ${l.name}.` } : { good: false, text: `Von Platz ${r.code} wird nichts gebraucht.` }; }
      if (r.type === 'unknown') return { good: false, text: 'Dieser Barcode ist keinem Artikel zugeordnet. Im Menü „Scannen“ kannst du ihn zuordnen.' };
      const same = r.type === 'article' ? lines.filter(l => l.article_id === r.id) : [];
      if (!same.length) return { good: false, text: 'Falscher Artikel. Der gehört nicht zu diesem Auftrag.' };
      let l = same.find(x => !saved.has(x.id) && (!r.batch || !x.batch || x.batch.toUpperCase() === r.batch.toUpperCase()));
      if (!l) return same.some(x => !saved.has(x.id)) ? { good: false, text: `Falsche Charge ${r.batch}. Gebraucht wird ${same.filter(x => !saved.has(x.id)).map(x => x.batch).join(' oder ')}.` } : { good: false, text: `${same[0].name} ist schon gepackt.` };
      if (l.batch && !r.batch && !await ask('Artikel stimmt. Und die Charge?', `Steht Charge ${l.batch} auf dem Karton? Im Barcode ist keine Charge gespeichert.`, `Ja, ${l.batch}`, 'Nein')) return { good: false, text: `Bitte einen Karton mit Charge ${l.batch} nehmen.` };
      await done(l);
      return open().length ? { good: true, text: `Richtig: ${unit(l.qty_units, l)} ${l.name}. Noch ${open().length}.` } : { close: true, good: true };
    };
    return { title: 'Packen', sub: `${o.no} · ${o.customer.name}`, tab: 'start', html: `<p style="margin-bottom:12px"><span class="tag" id="rest"></span> <span class="muted">Bereitstellen auf ${esc(o.pick.to_code)}</span></p><button class="btn primary big" id="sc" type="button" data-a="scan" style="margin-bottom:12px">${ic('scan')}Karton scannen</button><button class="btn primary big" id="fin" type="button" data-a="fin" style="margin-bottom:12px" hidden>Packen abschließen</button><div id="way"></div><div id="lines"></div>`,
      mount: show,
      on: { scan: () => scanInto('Karton prüfen', check), fin: async el => { el.disabled = true; try { await finish(); } catch (e) { toast(e.message, 7000); el.disabled = false; } },
        tick: async el => { const l = lines.find(x => x.id === el.dataset.id); if (saved.has(l.id)) { saved.delete(l.id); await save(); show(); } else await done(l); } },
      voice: {
        intro: () => (open()[0] ? sayLine(open()[0]) + ' Sag „fertig“, wenn du die Ware hast.' : 'Alles gepackt. Sag „ja“ zum Abschließen.'),
        async cmd(c) {
          const l = open()[0];
          if (c === 'done' && l) { await done(l); return this.intro(); }
          if (c === 'repeat') return this.intro();
          if (c === 'back') { const last = [...saved].pop(); if (!last) return 'Es ist noch nichts gepackt.'; saved.delete(last); await save(); show(); return this.intro(); }
          if (['yes', 'done'].includes(c) && !l) { try { await finish(); return 'Gebucht. Der Lieferschein kann jetzt erstellt werden.'; } catch (e) { return e.message; } }
          return null;
        } } };
  },

  tour(id) {
    const t = myTour(id), drive = t.state === 'unterwegs', next = t.stops.find(s => !s.done), late = t.day > today();
    const stop = s => {
      const addr = [s.street, [s.zip, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', '), openOrders = s.orders.filter(o => !o.delivered_at), hints = [...new Set(s.orders.map(o => o.ship_hint).filter(Boolean))];
      const win = [s.from_min != null && 'ab ' + clockMin(s.from_min), s.to_min != null && 'bis ' + clockMin(s.to_min)].filter(Boolean).join(' ');
      return `<div class="card stop ${s.done ? 'done' : drive && s === next ? 'now' : ''}"><div class="stop-head"><span class="stop-no">${s.pos}</span><b>${esc(s.customer)}</b><span class="num">${s.done ? 'zugestellt' : 'ca. ' + clockMin(s.arrive_min)}</span></div>
        <p>${esc(addr) || 'Keine Adresse'}</p><p class="muted">${packs(s.orders.reduce((n, o) => n + o.packages, 0))}${win ? ` · Annahme ${win}` : ''}</p>${hints.map(h => `<p class="pre">${esc(h)}</p>`).join('')}
        ${s.done ? '' : `<div class="btns">${addr ? `<button class="btn" type="button" data-a="copy" data-v="${esc(addr)}">Adresse kopieren</button>` : ''}${s.phone ? `<a class="btn" href="tel:${esc(s.phone.replace(/[^\d+]/g, ''))}">Anrufen</a>` : ''}</div>`}
        ${drive ? openOrders.map(o => `<div class="btns"><a class="btn primary" href="#zustellung/${o.id}">${s.orders.length > 1 ? esc(o.dn_no || o.no) + ' ' : ''}Zustellen</a><button class="btn" type="button" data-a="fail" data-id="${o.id}" data-no="${esc(o.no)}">Nicht zugestellt</button></div>`).join('') : ''}</div>`;
    };
    return { title: t.no, sub: `${tourDay(t.day)} · ${t.vehicle}`, tab: 'start', live: true, html: `<div class="card ${t.state === 'fertig' ? 'good' : ''}"><p><b>${t.state === 'fertig' ? 'Tour erledigt' : drive ? 'Unterwegs' : `Abfahrt ${clockMin(t.start_min)} Uhr`}</b></p><p class="muted">${halte(t.stops.length)} · ${packs(t.packages)} · etwa ${t.km} km · zurück gegen ${clockMin(t.end_min)} Uhr${t.break_min ? ` · mit ${t.break_min} Minuten Pause` : ''}</p></div>
      ${t.state === 'freigegeben' ? (late ? '<p class="muted" style="margin:0 0 12px">Beladen kannst du die Tour am Tag der Abfahrt.</p>' : `<a class="btn primary big" style="margin-bottom:12px" href="#beladen/${t.id}">Beladen und losfahren</a>`) : ''}
      ${t.stops.map(stop).join('')}<p class="muted small">Zeiten sind geschätzt, ohne Verkehr. Dein Standort wird nicht erfasst.</p>`,
      on: {
        copy: el => navigator.clipboard.writeText(el.dataset.v).then(() => toast('Adresse kopiert.'), () => toast('Kopieren ging nicht.')),
        fail: async el => {
          const why = ['Niemand da', 'Geschlossen', 'Annahme verweigert', 'Adresse nicht gefunden', 'Zeit reicht nicht'];
          const v = await sheet(`<h1>${esc(el.dataset.no)} nicht zugestellt</h1><p class="muted">Die Ware kommt mit zurück und wird neu eingeplant.</p>${list(why.map(w => `<button class="row" data-v="${w}"><div><b>${w}</b></div></button>`))}<div class="btns"><button class="btn" data-v="">Abbrechen</button></div>`);
          if (!v) return;
          try { await book('tourFail', { order_id: el.dataset.id, note: v }, `${el.dataset.no} nicht zugestellt`); } catch (e) { toast(e.message, 7000); }
          draw();
        },
      } };
  },

  beladen(id) {
    const t = myTour(id);
    if (t.state !== 'freigegeben') return V.tour(id);
    const os = [...t.stops].reverse().flatMap(s => s.orders.filter(o => !o.delivered_at && !o.out).map(o => ({ ...o, customer: s.customer, pos: s.pos })));
    const ready = os.filter(o => o.dn_no), rest = os.filter(o => !o.dn_no);
    return { title: 'Beladen', sub: `${t.no} · ${t.vehicle}`, tab: 'start', html: `<p class="muted" style="margin-bottom:12px">Zuerst einladen, was zuletzt ausgeliefert wird. Bitte jede Lieferung zählen.</p>
      <form data-f="ok">${ready.map(o => `<div class="card load"><div class="stop-head"><span class="stop-no">${o.pos}</span><b>${esc(o.customer)}</b></div><p class="muted">${esc(o.dn_no)} · ${packs(o.packages)} laut Lieferschein</p>${field('Gezählt und eingeladen', 'p-' + o.id, 'inputmode="numeric" pattern="[0-9]*" autocomplete="off"', 'leer = nicht dabei')}</div>`).join('')}
      ${rest.length ? `<div class="card warn"><b>Noch nicht gepackt</b>${rest.map(o => `<p>${esc(o.customer)} <span class="muted">${esc(o.no)}</span></p>`).join('')}<p class="muted">Ohne Lieferschein geht der Auftrag zurück in die Planung. Im Zweifel kurz warten, bis das Lager fertig ist.</p></div>` : ''}
      ${ready.length ? `${sigField('Deine Unterschrift')}${err}<div class="btns"><button class="btn primary big">Losfahren</button></div>` : ''}</form>`,
      mount: mountSig, on: { sigClear, ok: async f => {
        const orders = ready.filter(o => (f['p-' + o.id] || '').trim()).map(o => ({ id: o.id, packages: Number(f['p-' + o.id]) }));
        if (!orders.length) throw new Error('Bitte die eingeladenen Packstücke eintragen.');
        for (const x of orders) { const o = ready.find(y => y.id === x.id); if (x.packages !== o.packages) throw new Error(`${o.customer}: Laut Lieferschein sind es ${packs(o.packages)}. Bitte noch einmal zählen.`); }
        const n = os.length - orders.length;
        if (n && !await ask('Nicht alles dabei', `${n === 1 ? 'Ein Auftrag geht' : n + ' Aufträge gehen'} zurück in die Planung.`, 'So losfahren', 'Zurück')) return;
        const signature = $('.sig').signature();
        if (!signature && !await ask('Ohne Unterschrift?', 'Du hast noch nicht unterschrieben.', 'Ohne Unterschrift losfahren', 'Zurück')) return;
        await book('tourStart', { tour_id: id, orders, signature }, `${t.no} gestartet`); go('#tour/' + id);
      } } };
  },

  async uebergabe(id) {
    const o = await st.order(id), last = o.tour && o.tour.driver ? { driver: o.tour.driver, tour: o.tour.no, carrier: '' } : await kv.get('driver') || {};
    if (!o.dn || o.dn.handed_at) return V.auftrag(id);
    return { title: 'Übergabe an den Fahrer', sub: `${o.dn.no || o.no} · ${o.customer.name}`, html: `<div class="card">${o.pick.lines.map(l => `<p>${esc(unit(l.qty_units, l))} ${esc(l.name)}${l.batch ? ` <span class="muted">Charge ${esc(l.batch)}</span>` : ''}</p>`).join('')}</div>
      <form data-f="ok">${field('Gezählte Packstücke', 'packages', 'inputmode="numeric" pattern="[0-9]*" required autocomplete="off"', `laut Lieferschein ${o.dn.packages}`)}${field('Name des Fahrers', 'driver', `required autocomplete="off" value="${esc(last.driver)}"`)}
      <div class="two"><div>${field('Tour', 'tour', `required autocomplete="off" value="${esc(last.tour)}"`)}</div><div>${field('Spedition', 'carrier', `autocomplete="off" value="${esc(last.carrier)}"`)}</div></div>${sigField('Unterschrift des Fahrers')}${err}<div class="btns"><button class="btn primary big">Übergabe buchen</button></div></form>`,
      mount: mountSig, on: { sigClear, ok: async f => {
        if (Number(f.packages) !== o.dn.packages) throw new Error(`Laut Lieferschein sind es ${o.dn.packages} Packstücke. Bitte noch einmal zählen.`);
        const signature = $('.sig').signature();
        if (!signature && !await ask('Ohne Unterschrift?', 'Der Fahrer hat noch nicht unterschrieben.', 'Ohne Unterschrift buchen', 'Zurück')) return;
        await book('handover', { order_id: id, driver: f.driver, carrier: f.carrier, tour: f.tour, packages: Number(f.packages), signature }, `Übergabe ${o.dn.no || o.no}`);
        if (!o.tour) await kv.set('driver', { driver: f.driver, tour: f.tour, carrier: f.carrier }); go('#auftrag/' + id);
      } } };
  },

  async zustellung(id) {
    const o = await st.order(id);
    if (!o.dn || !o.dn.handed_at || o.dn.delivered_at) return V.auftrag(id);
    return { title: 'Zustellung', sub: `${o.dn.no || o.no} · ${o.customer.name}`, html: `<form data-f="ok">${field('Wer hat die Ware angenommen?', 'received_by', 'required autocomplete="off"')}
      <label class="check"><input type="checkbox" name="bad" data-bad>Etwas ist kaputt oder fehlt</label>
      <div id="dev" hidden>${o.pick.lines.map(l => `<div class="card"><b>${esc(l.name)}</b><p class="muted">${esc(unit(l.qty_units, l))}${l.batch ? ` · Charge ${esc(l.batch)}` : ''}</p><div class="two"><div>${field('Kaputt', 'd-' + l.id, 'inputmode="numeric" pattern="[0-9]*" value="0"')}</div><div>${field('Fehlt', 'm-' + l.id, 'inputmode="numeric" pattern="[0-9]*" value="0"')}</div></div></div>`).join('')}${field('Was ist passiert?', 'note', 'autocomplete="off"')}${photoField('Schaden fotografieren')}</div>
      ${sigField('Unterschrift des Empfängers')}${err}<div class="btns"><button class="btn primary big">Zustellung bestätigen</button></div></form>`,
      mount(root) { mountSig(root); mountPhoto(root); $('[data-bad]').onchange = e => { $('#dev').hidden = !e.target.checked; }; },
      on: { sigClear, ok: async (f, form) => {
        const n = v => { if (!/^\d+$/.test(v.trim() || '0')) throw new Error('Bitte nur ganze Zahlen bei „Kaputt“ und „Fehlt“.'); return Number(v); };
        const lines = f.bad ? o.pick.lines.map(l => ({ pick_line_id: l.id, damaged: n(f['d-' + l.id]), missing: n(f['m-' + l.id]) })).filter(l => l.damaged || l.missing) : [];
        for (const x of lines) { const l = o.pick.lines.find(y => y.id === x.pick_line_id); if (x.damaged + x.missing > l.qty_units) throw new Error(`${l.name}: Es wurden nur ${unit(l.qty_units, l)} geliefert.`); }
        if (f.bad && !lines.length) throw new Error('Bitte eintragen, wie viel kaputt ist oder fehlt.');
        const signature = $('.sig').signature();
        if (!signature && !await ask('Ohne Unterschrift?', 'Der Empfänger hat noch nicht unterschrieben.', 'Ohne Unterschrift bestätigen', 'Zurück')) return;
        await book('delivered', { order_id: id, received_by: f.received_by, lines, note: f.bad ? f.note : '', signature }, `Zustellung ${o.dn.no || o.no}`);
        if (f.bad && form.shot) await book('photo', { kind: 'schaden', image: form.shot, note: f.note, order_id: id }, `Schadensfoto ${o.dn.no || o.no}`);
        go(o.tour && st.home().tours.some(t => t.id === o.tour.id) ? '#tour/' + o.tour.id : '#auftrag/' + id);
      } } };
  },

  async klaeren(id) {
    const o = await st.order(id);
    if (!o.dn || o.dn.deviation !== 'offen') return V.auftrag(id);
    const bad = (o.pick.lines || []).filter(l => l.damaged_units || l.missing_units);
    return { title: 'Abweichung klären', sub: `${o.dn.no || o.no} · ${o.customer.name}`, html: `<div class="card bad">${bad.map(l => `<p><b>${esc(l.name)}</b>: ${[l.damaged_units && l.damaged_units + ' kaputt', l.missing_units && l.missing_units + ' fehlt'].filter(Boolean).join(', ')}</p>`).join('') || '<p>Der Kunde hat Bruch oder Fehlmenge gemeldet.</p>'}${o.dn.deviation_note ? `<p class="pre">${esc(o.dn.deviation_note)}</p>` : ''}</div>${photoGrid(o.photos)}
      <form data-f="ok"><label for="f-note">Wie wurde es geklärt?</label><textarea id="f-note" name="note" required placeholder="z. B. Ersatz kommt mit der nächsten Tour"></textarea><p class="muted small" style="margin-top:8px">Danach kann die Rechnung über die tatsächlich angenommene Menge entstehen.</p>${err}<div class="btns"><button class="btn primary big">Als geklärt speichern</button></div></form>`,
      on: { ok: async f => { await book('clear', { order_id: id, note: f.note }, `Abweichung zu ${o.no} geklärt`); go('#auftrag/' + id); } } };
  },

  angebot(id) {
    const d = S.home.drafts.find(x => x.id === id);
    if (!d) return { title: 'Angebot', html: '<div class="card good"><b>Erledigt</b><p>Dieses Angebot ist kein Entwurf mehr.</p></div>' };
    return { title: d.customer, sub: d.no, html: `<div class="card"><p class="muted">Angebotsentwurf vom ${fmtD(d.date)}</p><p class="stock num">${eur(d.gross)}</p></div><div class="btns"><a class="btn" target="_blank" href="/doc/${d.id}">Ansehen</a><a class="btn" href="#kunde/${d.customer_id}">Kunde</a></div><div class="btns"><button class="btn primary big" type="button" data-a="ok">Freigeben</button></div>`,
      on: { ok: async el => {
        if (!await ask('Angebot freigeben?', `${d.no} geht an ${d.customer}. Ist eine E-Mail-Adresse hinterlegt, wird es sofort verschickt.`, 'Freigeben')) return;
        el.disabled = true; try { toast((await api('POST', `/api/documents/${id}/action`, { action: 'release' })).message, 6000); await st.refresh().catch(() => {}); go('#start'); } catch (e) { toast(e.message, 6000); el.disabled = false; }
      } } };
  },

  async kunde(id) {
    const c = await api('GET', '/api/app/customers/' + id), adr = [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return { title: c.name, sub: [c.no, c.stage].filter(Boolean).join(' · '), html: `<div class="card">${c.contact ? `<p><b>${esc(c.contact)}</b></p>` : ''}<p>${esc(adr) || '<span class="muted">Keine Adresse</span>'}</p><div class="btns">${c.phone ? `<a class="btn" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">Anrufen</a>` : ''}${c.email ? `<a class="btn" href="mailto:${esc(c.email)}">E-Mail</a>` : ''}${adr ? `<a class="btn" target="_blank" rel="noreferrer" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(adr)}">Karte</a>` : ''}</div></div>
      <div class="btns" style="margin-bottom:14px"><a class="btn primary" href="#neuer-auftrag/${id}">Neuer Auftrag</a><a class="btn" href="#notiz/${id}">Notiz</a><a class="btn" href="#foto/kunde/${id}">Foto</a></div>
      ${c.note ? `<h2>Notizen</h2><div class="card pre">${esc(c.note)}</div>` : ''}
      ${c.documents.length ? `<h2>Belege</h2>${list(c.documents.map(d => { const inner = `<div><b>${esc(d.type)} ${esc(d.no)}</b><small>${fmtD(d.date)} · ${eur(d.gross)}</small></div><span class="tag ${/überfällig/.test(d.status) ? 'bad' : /bezahlt|erledigt|abgeschlossen/.test(d.status) ? 'good' : ''}">${esc(d.status)}</span>`; return d.type === 'Auftrag' ? `<a class="row" href="#auftrag/${d.id}">${inner}</a>` : `<a class="row" target="_blank" href="/doc/${d.id}">${inner}</a>`; }))}` : ''}
      ${c.photos.length ? `<h2>Fotos</h2>${photoGrid(c.photos)}` : ''}` };
  },

  'neuer-kunde'() {
    return { title: 'Neuer Kunde', html: `<form data-f="ok">${field('Firma oder Name', 'name', 'required autocomplete="off"')}${field('Ansprechpartner', 'contact', 'autocomplete="off"')}${field('Telefon', 'phone', 'type="tel" autocomplete="off"')}${field('E-Mail', 'email', 'type="email" autocomplete="off"')}${field('Straße und Hausnummer', 'street', 'autocomplete="off"')}<div class="two"><div>${field('PLZ', 'zip', 'inputmode="numeric" autocomplete="off"')}</div><div>${field('Ort', 'city', 'autocomplete="off"')}</div></div>
      <label for="f-source">Woher kommt die Anfrage?</label><select id="f-source" name="source">${['Telefon', 'E-Mail', 'Besuch', 'Messe', 'Empfehlung'].map(x => `<option>${x}</option>`).join('')}</select><label for="f-note">Notiz</label><textarea id="f-note" name="note"></textarea>
      <label class="check"><input type="checkbox" name="consent">Einwilligung zur Datenspeicherung liegt vor</label>${err}<div class="btns"><button class="btn primary big">Kunde anlegen</button></div></form>`,
      on: { ok: async f => { const r = await book('customer', { ...f, consent: !!f.consent }, `Neuer Kunde ${f.name}`); go(r.id ? '#kunde/' + r.id : '#start'); } } };
  },

  async 'neuer-auftrag'(cid) {
    let cu = cid ? await api('GET', '/api/app/customers/' + cid) : null; const lines = [];
    const arts = S.home.articles, opts = arts.map(a => `<option value="${a.id}">${esc(a.name)} (${esc(a.sku)})</option>`).join('');
    const show = () => { $('#pos').innerHTML = list(lines.map((l, i) => `<div class="row"><div><b>${esc(l.a.name)}</b><small>${esc(l.a.unit)}</small></div><input style="width:84px" inputmode="numeric" pattern="[0-9]*" aria-label="Menge ${esc(l.a.name)}" data-i="${i}" value="${l.qty}"><button class="icon" type="button" data-a="del" data-i="${i}" aria-label="${esc(l.a.name)} entfernen">✕</button></div>`)); $$('#pos input').forEach(x => { x.oninput = () => { lines[x.dataset.i].qty = x.value; }; }); };
    const add = a => { const l = lines.find(x => x.a.id === a.id); if (l) l.qty = Number(l.qty) + 1; else lines.push({ a, qty: 1 }); show(); };
    const pickC = () => { $('#cust').innerHTML = cu ? `<div class="card"><b>${esc(cu.name)}</b>${cu.city ? `<p class="muted">${esc(cu.city)}</p>` : ''}</div>` : `<label for="cq">Kunde</label><input id="cq" autocomplete="off" placeholder="Name eingeben"><div id="ch" style="margin-top:8px"></div>`; const i = $('#cq'); let t; if (i) i.oninput = () => { clearTimeout(t); t = setTimeout(async () => { try { const r = i.value.trim().length > 1 ? (await api('GET', '/api/app/search?q=' + encodeURIComponent(i.value))).customers : []; $('#ch').innerHTML = list(r.map(c => `<button class="row" type="button" data-id="${c.id}"><div><b>${esc(c.name)}</b><small>${esc(c.city)}</small></div></button>`)); $$('#ch button').forEach((b, n) => { b.onclick = () => { cu = r[n]; pickC(); }; }); } catch (e) { $('#ch').innerHTML = `<p class="err">${esc(e.message)}</p>`; } }, 250); }; };
    return { title: 'Neuer Auftrag', html: `<div id="cust"></div><h2>Artikel</h2><div id="pos"></div><div class="with-btn"><select aria-label="Artikel hinzufügen" id="art"><option value="">Artikel hinzufügen</option>${opts}</select><button class="btn" type="button" data-a="scan" aria-label="Artikel scannen">${ic('scan')}</button></div>
      <form data-f="ok">${field('Bestellnummer des Kunden', 'ref', 'autocomplete="off" maxlength="80"', 'falls vorhanden')}<p class="muted small" style="margin-top:10px">Die Preise kommen aus der Preisliste.</p>${err}<div class="btns"><button class="btn primary big">Auftrag anlegen</button></div></form>`,
      mount() { pickC(); show(); $('#art').onchange = e => { const a = arts.find(x => x.id === e.target.value); if (a) add(a); e.target.value = ''; }; },
      on: { del: el => { lines.splice(el.dataset.i, 1); show(); },
        scan: () => scanInto('Artikel scannen', async code => { const r = await st.scan(code), a = r.type === 'article' && arts.find(x => x.id === r.id); if (!a) return { good: false, text: 'Das ist kein bekannter Artikel.' }; add(a); return { good: true, text: `${a.name} hinzugefügt (${lines.find(l => l.a.id === a.id).qty}).` }; }),
        ok: async f => {
          if (!cu) throw new Error('Bitte einen Kunden auswählen.'); if (!lines.length) throw new Error('Bitte mindestens einen Artikel hinzufügen.');
          for (const l of lines) if (!/^[1-9]\d*$/.test(String(l.qty).trim())) throw new Error(`Bitte eine Menge für ${l.a.name} eingeben.`);
          const r = await book('order', { customerId: cu.id, ref: f.ref, lines: lines.map(l => ({ article_id: l.a.id, qty: Number(l.qty) })) }, `Auftrag für ${cu.name}`); go(r.id ? '#auftrag/' + r.id : '#start');
        } } };
  },

  async notiz(cid) {
    if (!cid) return { title: 'Notiz: welcher Kunde?', html: '<input id="cq" autocomplete="off" placeholder="Kunde suchen" aria-label="Kunde suchen"><div id="ch" style="margin-top:10px"></div>', mount: () => chooser('notiz') };
    const c = await api('GET', '/api/app/customers/' + cid);
    return { title: 'Notiz', sub: c.name, html: `<form data-f="ok"><label for="f-text">Was soll festgehalten werden?</label><textarea id="f-text" name="text" required maxlength="1000" rows="6"></textarea>${err}<div class="btns"><button class="btn primary big">Notiz speichern</button></div></form>`,
      on: { ok: async f => { await book('note', { customer_id: cid, text: f.text }, `Notiz zu ${c.name}`); go('#kunde/' + cid); } } };
  },

  async foto(what, id) {
    const o = what === 'auftrag' ? await st.order(id) : null, a = what === 'artikel' ? S.home.articles.find(x => x.id === id) : null, c = what === 'kunde' ? await api('GET', '/api/app/customers/' + id) : null;
    const target = o ? `${(o.dn && o.dn.no) || o.no} · ${o.customer.name}` : a ? a.name : c ? c.name : '';
    return { title: 'Foto', sub: target || 'Beleg, Schaden oder Lieferung', html: `<form data-f="ok"><label for="f-kind">Was zeigt das Foto?</label><select id="f-kind" name="kind">${[['schaden', 'Schaden'], ['lieferung', 'Lieferung'], ['beleg', 'Beleg oder Lieferschein'], ['sonstiges', 'Etwas anderes']].map(([k, t]) => `<option value="${k}" ${k === (c ? 'sonstiges' : 'schaden') ? 'selected' : ''}>${t}</option>`).join('')}</select>${photoField()}<label for="f-note">Bemerkung</label><textarea id="f-note" name="note" maxlength="300"></textarea>${err}<div class="btns"><button class="btn primary big">Foto speichern</button></div></form>${!target ? '<p style="margin-top:16px"><a href="#fotos">Alle Fotos ansehen</a></p>' : ''}`,
      mount: mountPhoto, on: { ok: async (f, form) => { if (!form.shot) throw new Error('Bitte zuerst ein Foto aufnehmen.'); await book('photo', { kind: f.kind, image: form.shot, note: f.note, ...(o ? { order_id: id } : a ? { article_id: id } : c ? { customer_id: id } : {}) }, 'Foto' + (target ? ' zu ' + target : '')); if (target) back(); else go('#fotos'); } } };
  },
  async fotos() { const { photos } = await api('GET', '/api/app/photos'); return { title: 'Fotos', html: photoGrid(photos) + (photos.length ? '' : '<div class="card"><p>Noch keine Fotos.</p></div>') + '<div class="btns"><a class="btn primary" href="#foto">Foto aufnehmen</a></div>' }; },

  // ---------- Zeiten ----------
  async zeit(month) {
    const h = st.home(), now = new Date(), cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`; month = month || cur;
    const [y, m] = month.split('-').map(Number), shift = n => { const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
    let t = null; try { t = await api('GET', '/api/app/time?month=' + month); } catch (e) { if (!e.offline) throw e; }
    entries = new Map(); if (t) for (const d of t.days) for (const e of d.entries) entries.set(e.id, e);
    return { title: 'Meine Zeit', live: true, html: clockCard(h.time) + `<div class="pick-head" style="margin:18px 0 8px"><a class="btn" href="#zeit/${shift(-1)}" aria-label="Voriger Monat">${ic('back')}</a><b>${new Date(y, m - 1, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</b>${month < cur ? `<a class="btn" href="#zeit/${shift(1)}" aria-label="Nächster Monat">${ic('next')}</a>` : '<span style="width:62px"></span>'}</div>
      ${t ? `<div class="card clock"><span>Gearbeitet</span><b class="num">${hm(t.workMs)} Std.</b></div>${t.days.map(d => `<div class="list"><div class="row"><div><b>${new Date(d.day + 'T12:00').toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit' })}</b><small>Pause ${hm(d.breakMs)}${d.corrected ? ' · korrigiert' : ''}</small>${d.hints.map(x => `<small style="color:var(--warn)">${esc(x)}</small>`).join('')}</div><b class="num">${hm(d.workMs)}</b></div>${d.entries.map(e => `<a class="row" href="#zeit-eintrag/${e.id}/${encodeURIComponent(e.started_at)}/${encodeURIComponent(e.ended_at || '')}"><div class="num">${fmtT(e.started_at)} bis ${e.ended_at ? fmtT(e.ended_at) : 'jetzt'}${e.start_via || e.end_via ? `<br><small class="muted">${esc([...new Set([e.start_via, e.end_via].filter(Boolean))].join(', '))}</small>` : ''}</div>${ic('next')}</a>`).join('')}</div>`).join('') || '<p class="muted">Keine Zeiten in diesem Monat.</p>'}` : '<p class="muted">Die Übersicht braucht Internet. Kommen, Pause und Gehen funktionieren trotzdem.</p>'}
      <div class="btns"><a class="btn" href="#zeit-eintrag">Zeit nachtragen</a>${owner() ? `<a class="btn" href="#zeit-team/${month}">Zeiten aller</a>` : ''}</div>` };
  },
  'zeit-eintrag'(id = '', from = '', to = '', uid = '', name = '') {
    const loc = d => { const x = d ? new Date(d) : new Date(); return new Date(x - x.getTimezoneOffset() * 60e3).toISOString().slice(0, 16); }, old = entries.get(id);
    return { title: id ? 'Zeit ändern' : 'Zeit nachtragen', sub: name || undefined, tab: 'zeit', html: `<form data-f="ok">${field('Beginn', 'started_at', `type="datetime-local" required value="${loc(from)}"`)}${field('Ende', 'ended_at', `type="datetime-local" required value="${to ? loc(to) : from ? loc(from).slice(0, 11) : loc('')}"`)}${field('Grund', 'note', `required maxlength="300" autocomplete="off" placeholder="z. B. Gehen vergessen" value="${esc(old ? old.note : '')}"`)}<p class="muted small" style="margin-top:10px">Alter und neuer Wert stehen danach im Änderungsprotokoll.</p>${err}<div class="btns"><button class="btn primary big">Speichern</button></div>${id ? '<div class="btns"><button class="btn danger" type="button" data-a="del">Eintrag löschen</button></div>' : ''}</form>`,
      mount() { if (from && !to) $('[name=ended_at]').value = loc(new Date(Math.min(+new Date(from) + 8 * 36e5, Date.now()))); },
      on: {
        ok: async f => { const r = await api(id ? 'PUT' : 'POST', '/api/app/time/entries' + (id ? '/' + id : ''), { started_at: new Date(f.started_at).toISOString(), ended_at: new Date(f.ended_at).toISOString(), note: f.note, ...(uid && !id ? { user_id: uid } : {}) }); toast(r.message); back(); st.refresh().catch(() => {}); },
        del: async () => { const note = $('[name=note]').value.trim(); if (!note) return toast('Bitte zuerst den Grund eintragen.'); if (!await ask('Eintrag löschen?', 'Die Löschung steht danach im Änderungsprotokoll.', 'Löschen', 'Behalten', true)) return; try { toast((await api('DELETE', '/api/app/time/entries/' + id, { note })).message); back(); st.refresh().catch(() => {}); } catch (e) { toast(e.message); } },
      } };
  },
  async 'zeit-team'(month, uid, name) {
    if (uid) {
      const t = await api('GET', `/api/app/time?month=${month}&user=${uid}`); entries = new Map(t.days.flatMap(d => d.entries.map(e => [e.id, e])));
      return { title: name, sub: month, tab: 'zeit', html: `<div class="card clock"><span>Gearbeitet</span><b class="num">${hm(t.workMs)} Std.</b></div>${t.days.map(d => `<h2>${fmtD(d.day)} · ${hm(d.workMs)}</h2>${d.hints.map(x => `<p class="small" style="color:var(--warn)">${esc(x)}</p>`).join('')}${list(d.entries.map(e => row(`#zeit-eintrag/${e.id}/${encodeURIComponent(e.started_at)}/${encodeURIComponent(e.ended_at || '')}/${uid}/${encodeURIComponent(name)}`, `${fmtT(e.started_at)} bis ${e.ended_at ? fmtT(e.ended_at) : 'jetzt'}`, [...new Set([e.start_via, e.end_via, e.note].filter(Boolean))].join(' · '))))}`).join('')}<div class="btns"><a class="btn" href="#zeit-eintrag////${uid}/${encodeURIComponent(name)}">Zeit nachtragen</a></div>` };
    }
    const { people } = await api('GET', '/api/app/time/team?month=' + month);
    return { title: 'Zeiten aller', sub: month, tab: 'zeit', html: list(people.map(p => row(`#zeit-team/${month}/${p.id}/${encodeURIComponent(p.name)}`, p.name, [{ arbeit: 'arbeitet gerade', pause: 'in der Pause', frei: 'nicht eingestempelt' }[p.state], p.hints && `${p.hints} ${p.hints === 1 ? 'Tag' : 'Tage'} mit Hinweis`].filter(Boolean).join(' · '), `<b class="num">${hm(p.workMs)}</b>`))) + `<div class="btns"><a class="btn" href="/api/app/time/team.csv?month=${month}" download>Als Tabelle laden</a></div>` };
  },

  // ---------- Mehr ----------
  warteschlange() {
    const ms = S.queue.filter(st.mine), other = S.queue.length - ms.length;
    return { title: 'Noch nicht gesendet', live: true, html: (ms.map(q => `<div class="card ${q.error ? 'bad' : ''}"><b>${esc(q.label)}</b><p class="muted">${fmtD(q.at)}, ${fmtT(q.at)} Uhr</p>${q.error ? `<p>${esc(q.error)}</p><div class="btns"><button class="btn" type="button" data-a="retry" data-id="${q.id}">Noch einmal senden</button><button class="btn danger" type="button" data-a="drop" data-id="${q.id}">Verwerfen</button></div>` : '<p>Wartet auf Internet und wird dann von selbst gesendet.</p>'}</div>`).join('') || '<div class="card good"><b>Alles gesendet</b><p>Auf dem Handy wartet nichts.</p></div>') + (other ? `<p class="muted">${other} weitere von einer anderen Anmeldung oder Firma. Sie werden gesendet, sobald dort wieder angemeldet wird.</p>` : '') + (ms.some(q => !q.error) ? '<div class="btns"><button class="btn primary" type="button" data-a="now">Jetzt senden</button></div>' : ''),
      on: { retry: el => st.retry(+el.dataset.id), now: () => st.flush(), drop: async el => { const q = S.queue.find(x => x.id === +el.dataset.id); if (q && await ask('Buchung verwerfen?', `„${q.label}“ wird gelöscht und nicht gebucht.`, 'Verwerfen', 'Behalten', true)) st.discard(q.id); } } };
  },
  async mehr() {
    const cos = S.me ? S.me.companies : [], push = await Push.state();
    const toggle = (a, on, t, s) => `<label class="row"><div><b>${t}</b><small>${s}</small></div><input type="checkbox" data-t="${a}" ${on ? 'checked' : ''}></label>`;
    return { title: 'Mehr', html: `<div class="list">${push.can ? toggle('push', push.on, 'Benachrichtigungen', 'Neue Aufträge, Schäden, Abweichungen und Chat') : `<div class="row"><div><b>Benachrichtigungen</b><small>${push.why}</small></div></div>`}
      ${Voice.can ? toggle('voice', Voice.on(), 'Sprachbefehle', 'Hände frei, zum Beispiel beim Packen. Braucht Internet.') : '<div class="row"><div><b>Sprachbefehle</b><small>Dieser Browser kann keine Spracherkennung. Auf Android geht es mit Chrome, auf dem iPhone mit Safari.</small></div></div>'}${X.aiRow(toggle)}</div>
      ${X.more()}
      ${installed() ? '' : `<div class="card"><b>Auf den Startbildschirm</b><p class="muted">${installer ? 'Dann öffnet sich die App wie jede andere.' : /iPhone|iPad/.test(navigator.userAgent) ? 'In Safari auf „Teilen“ tippen, dann „Zum Home-Bildschirm“.' : 'Im Browser-Menü „App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.'}</p>${installer ? '<div class="btns"><button class="btn primary" type="button" data-a="install">App installieren</button></div>' : ''}</div>`}
      ${list([row('#warteschlange', 'Noch nicht gesendet', '', S.queue.length ? `<span class="tag warn">${S.queue.length}</span>` : ''), row('#fotos', 'Fotos'), `<a class="row" target="_blank" href="/etiketten"><div><b>Etiketten drucken</b><small>QR-Codes für Regale und Artikel</small></div>${ic('next')}</a>`, `<a class="row" target="_blank" href="/"><div><b>Büro-Ansicht öffnen</b></div>${ic('next')}</a>`])}
      ${cos.length > 1 ? `<label for="co">Firma</label><select id="co">${cos.map(c => `<option value="${c.id}" ${c.id === S.home.company.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>` : ''}
      <div class="btns"><button class="btn danger" type="button" data-a="out">Abmelden</button></div><p class="muted small" style="margin-top:14px">Angemeldet als ${esc(S.home.user.email)}</p>`,
      mount(root) {
        $$('[data-t]', root).forEach(i => { i.onchange = async () => { i.disabled = true; try { if (i.dataset.t === 'push') await (i.checked ? Push.enable() : Push.off()); else if (i.dataset.t === 'photoAi') await X.setAi(i.checked); else await Voice.set(i.checked); } catch (e) { toast(e.message, 6000); } draw(); }; });
        const co = $('#co', root); if (co) co.onchange = async () => { try { if (Push.isOn()) await Push.off(true); await api('POST', '/api/session/company', { companyId: co.value }); await st.login(); toast(S.home.company.name); go('#start'); } catch (e) { toast(e.message); draw(); } };
      },
      on: { out: logout, install: async () => { installer.prompt(); await installer.userChoice; installer = null; draw(); } } };
  },
  team() {
    if (!window.CosTeam) return V.start();
    if (!S.online) throw new Error('Schichtplan, Urlaub und Schulung brauchen Internet.');
    return { title: 'Team', html: '<div id="team"></div>', mount: () => window.CosTeam.render($('#team'), { api, me: { id: S.home.user.id, name: S.home.user.name }, role: S.home.role, company: { id: S.home.company.id, name: S.home.company.name }, toast }) };
  },
};
const X = CosExtras({ st, S, kv, api, $, $$, esc, ic, row, list, field, err, toast, sheet, ask, go, draw, book, owner, unit, fmtD, fmtT, clockCard, current: () => view && view.name });
Object.assign(V, X.V);
let entries = new Map();
function chooser(target) {
  const i = $('#cq'); let t; i.focus();
  i.oninput = () => { clearTimeout(t); t = setTimeout(async () => { try { const r = i.value.trim().length > 1 ? (await api('GET', '/api/app/search?q=' + encodeURIComponent(i.value))).customers : []; $('#ch').innerHTML = list(r.map(c => row(`#${target}/${c.id}`, c.name, c.city))) || (i.value.trim().length > 1 ? '<p class="muted">Nichts gefunden.</p>' : ''); } catch (e) { $('#ch').innerHTML = `<p class="err">${esc(e.message)}</p>`; } }, 250); };
}

// ---------- Benachrichtigungen ----------
const Push = {
  isOn: () => localStorage.getItem('cos-push') === '1',
  async sub() { const r = await navigator.serviceWorker.getRegistration('/app/'); return r ? r.pushManager.getSubscription() : null; },
  async state() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { can: false, why: /iPhone|iPad/.test(navigator.userAgent) ? 'Auf dem iPhone erst möglich, wenn die App auf dem Home-Bildschirm liegt.' : 'Dieser Browser unterstützt das nicht.' };
    if (Notification.permission === 'denied') return { can: false, why: 'Im Browser gesperrt. Bitte in den Einstellungen für diese Seite erlauben.' };
    return { can: true, on: this.isOn() && !!await this.sub().catch(() => null) };
  },
  async enable() {
    if (await Notification.requestPermission() !== 'granted') throw new Error('Ohne deine Erlaubnis kann das Handy nichts anzeigen.');
    const { publicKey } = await api('GET', '/api/app/push'), reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    let sub;
    try { sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); }
    catch (_) { throw new Error('Der Nachrichtendienst des Browsers ist nicht erreichbar.'); }
    toast((await api('POST', '/api/app/push', sub.toJSON())).message); localStorage.setItem('cos-push', '1');
  },
  async off(quiet) {
    const sub = await this.sub().catch(() => null); localStorage.removeItem('cos-push');
    if (!sub) return;
    await api('POST', '/api/app/push/off', { endpoint: sub.endpoint }).catch(e => { if (!quiet) throw e; });
    await sub.unsubscribe(); if (!quiet) toast('Benachrichtigungen sind aus.');
  },
};

// ---------- Sprachbefehle ----------
const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
const Voice = {
  can: !!Rec && 'speechSynthesis' in window, live: false, text: '', rec: null, speaking: false, confirm: null,
  on() { return this.can && localStorage.getItem('cos-voice') === '1'; },
  async set(v) {
    if (v && !await ask('Sprachbefehle einschalten?', 'Zum Erkennen schickt der Browser die Aufnahme an seinen Anbieter, bei Chrome an Google, bei Safari an Apple. Company OS speichert keine Aufnahmen. Zugehört wird nur, solange das Mikrofon rot ist.', 'Einschalten')) return;
    if (v) localStorage.setItem('cos-voice', '1'); else { localStorage.removeItem('cos-voice'); this.stop(); }
  },
  toggle() { if (this.live) this.stop(); else this.start(); },
  start() {
    if (!S.online) return toast('Sprachbefehle brauchen Internet.');
    this.live = true; this.text = ''; this.fails = 0; chrome();
    this.say(view.voice ? view.voice.intro() : 'Ich höre zu.');
  },
  stop() { this.live = false; this.confirm = null; if (this.rec) { this.rec.onend = null; try { this.rec.abort(); } catch (_) {} this.rec = null; } if (this.can) speechSynthesis.cancel(); this.speaking = false; if (view && $('main')) chrome(); },
  // Während gesprochen wird, ist das Mikrofon aus, damit sich die App nicht selbst hört
  say(t) {
    if (!t) return this.listen();
    this.text = t; bars(); this.speaking = true;
    if (this.rec) { try { this.rec.abort(); } catch (_) {} }
    const u = new SpeechSynthesisUtterance(t); u.lang = 'de-DE';
    const end = () => { clearTimeout(guard); if (!this.speaking) return; this.speaking = false; this.listen(); }, guard = setTimeout(end, 3000 + t.length * 110);
    u.onend = u.onerror = end; speechSynthesis.cancel(); speechSynthesis.speak(u);
  },
  listen() {
    if (!this.live || this.speaking || document.hidden) return;
    const r = this.rec = new Rec(); r.lang = 'de-DE'; r.interimResults = false; r.maxAlternatives = 1;
    r.onresult = e => { this.fails = 0; this.hear(e.results[e.results.length - 1][0].transcript); };
    r.onerror = e => {
      if (['not-allowed', 'service-not-allowed'].includes(e.error)) { this.stop(); toast('Das Mikrofon ist gesperrt. Bitte im Browser erlauben.', 6000); }
      else if (e.error === 'network' && ++this.fails > 2) { this.stop(); toast('Die Spracherkennung ist gerade nicht erreichbar.', 6000); }
    };
    r.onend = () => { if (this.rec === r) { this.rec = null; if (!this.speaking) setTimeout(() => this.listen(), 250); } };
    try { r.start(); } catch (_) {}
  },
  async hear(t) {
    const { cmd, arg } = CosVoice.parse(t); this.text = `„${t}“`; bars();
    try { this.say(await this.run(cmd, arg)); } catch (e) { this.say(e.message); }
  },
  async run(cmd, arg) {
    if (cmd === 'stop') { setTimeout(() => this.stop(), 0); return ''; }
    if (this.confirm) { const c = this.confirm; this.confirm = null; if (cmd === 'yes') return c(); return 'Abgebrochen.'; }
    if (view.voice) { const r = await view.voice.cmd(cmd); if (r !== null) return r; }
    const clk = { in: ['Einstempeln', 'in'], pause: ['Pause starten', 'pause'], out: ['Ausstempeln', 'out'] }[cmd];
    if (clk) { this.confirm = async () => { const r = await st.book('clock', { action: clk[1] }, clk[0]); return r.queued ? 'Gespeichert.' : r.message; }; return `${clk[0]}? Sag ja oder nein.`; }
    if (cmd === 'scan') { openScan(); return 'Kamera ist an.'; }
    if (cmd === 'search') { go('#suche/' + encodeURIComponent(arg)); return `Suche nach ${arg}.`; }
    if (cmd === 'order') { const hit = st.home().orders.filter(o => o.no.replace(/\D/g, '').endsWith(arg) || +o.no.split('-').pop() === +arg); if (hit.length !== 1) return hit.length ? 'Mehrere Aufträge passen. Bitte die ganze Nummer sagen.' : `Auftrag ${arg} ist nicht offen.`; go('#auftrag/' + hit[0].id); return `Auftrag für ${hit[0].customer}: ${STEP[hit[0].step][0]}.`; }
    if (cmd === 'pack') { const o = view.name === 'auftrag' ? { id: view.path.split('/')[1] } : st.home().orders.find(x => x.step === 'packen'); if (!o) return 'Gerade ist nichts zu packen.'; go('#packen/' + o.id); await until(() => view && view.path === 'packen/' + o.id); return view.voice ? view.voice.intro() : ''; }
    if (cmd === 'damage') { go(view.name === 'auftrag' ? '#foto/auftrag/' + view.path.split('/')[1] : '#foto'); return 'Bitte das Foto aufnehmen.'; }
    if (cmd === 'time') { go('#zeit'); const t = st.home().time; return `Heute ${hm(t.workedMs + (t.state === 'arbeit' ? Date.now() - t.loaded : 0)).replace(':', ' Stunden ')} Minuten.`; }
    if (cmd === 'start') { go('#start'); const h = st.home(), n = k => h.orders.filter(o => o.step === k).length; return `${h.receive.length} Wareneingänge, ${n('packen')} zu packen, ${n('uebergeben')} zu übergeben.`; }
    if (cmd === 'back') { back(); return ''; }
    if (cmd === 'help') return 'Du kannst sagen: Scannen. Packen. Suche Oliven. Auftrag zwölf. Einstempeln. Pause. Feierabend. Zeiten. Foto. Stopp.';
    return cmd ? '' : 'Das habe ich nicht verstanden. Sag Hilfe für alle Befehle.';
  },
};
const until = async (fn, ms = 4000) => { const t = Date.now(); while (!fn() && Date.now() - t < ms) await new Promise(r => setTimeout(r, 50)); };
document.addEventListener('visibilitychange', () => { if (document.hidden) Voice.stop(); }); // im Hintergrund hört die App nie zu

// ---------- Start ----------
let installer = null;
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; if (view && view.name === 'mehr') draw(); });
// Schichtplan, Urlaub und Schulung kommen aus einem eigenen Baustein, falls er auf dem Server vorhanden ist
function loadTeam() { if (window.CosTeam || $('#team-js')) return; const s = document.createElement('script'); s.id = 'team-js'; s.src = '/team.js'; s.onload = () => { if (window.CosTeam && view) { chrome(); if (location.hash === '#team') draw(); } }; s.onerror = () => s.remove(); document.head.append(s); }

(async () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(e => console.warn('[sw]', e.message));
    navigator.serviceWorker.addEventListener('message', e => { if (e.data && typeof e.data.open === 'string') go(e.data.open || '#start'); });
  }
  try { await st.start(); }
  catch (e) { $('#root').innerHTML = `<div class="login"><h1>Kein Internet</h1><p class="muted">${e.offline ? 'Beim ersten Öffnen braucht die App einmal Internet.' : esc(e.message)}</p><div class="btns"><button class="btn primary big" type="button">Noch einmal</button></div></div>`; $('.login button').onclick = () => location.reload(); return; }
  if (!S.home || !S.me || S.me.user.mustChangePw || S.needLogin && !S.queue.length) { if (S.needLogin) { S.home = S.me = null; await Promise.all(['me', 'home', 'snap', 'driver'].map(kv.del)); } return loginView(); }
  loadTeam(); await draw();
})();
})();
