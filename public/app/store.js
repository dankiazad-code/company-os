'use strict';
// Daten der App: Verbindung zum Server, Zwischenspeicher auf dem Handy und Warteschlange für Buchungen ohne Internet.
(function () {
  const uuid = () => crypto.randomUUID();

  // ---------- Speicher auf dem Handy (IndexedDB) ----------
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((ok, no) => {
    const r = indexedDB.open('cos-app', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('queue', { keyPath: 'id', autoIncrement: true }); };
    r.onsuccess = () => ok(r.result); r.onerror = () => { dbp = null; no(r.error); };
  }));
  // Fertig erst, wenn die Daten wirklich geschrieben sind
  const tx = async (store, mode, fn) => {
    const d = await open();
    return new Promise((ok, no) => { const t = d.transaction(store, mode), r = fn(t.objectStore(store)); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error || new Error('Speicher voll')); });
  };
  const kv = {
    get: k => tx('kv', 'readonly', s => s.get(k)),
    set: (k, v) => tx('kv', 'readwrite', s => s.put(v, k)),
    del: k => tx('kv', 'readwrite', s => s.delete(k)),
    clear: () => tx('kv', 'readwrite', s => s.clear()),
  };

  // ---------- Verbindung ----------
  const S = { me: null, home: null, snap: null, queue: [], online: navigator.onLine, needLogin: false, onchange: () => {} };
  const changed = () => S.onchange();
  function setOnline(v) { if (S.online !== v) { S.online = v; changed(); if (v) flush(); } }

  async function api(method, path, body, ms = 20000) {
    const ab = new AbortController(), timer = setTimeout(() => ab.abort(), ms);
    let r, data;
    try {
      r = await fetch(path, { method, signal: ab.signal, cache: 'no-store', credentials: 'same-origin', headers: { 'X-COS': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      data = await r.json();
    } catch (_) {
      if (r) { const e = new Error('Der Server antwortet gerade nicht richtig. Bitte gleich noch einmal versuchen.'); e.status = r.status >= 400 ? r.status : 502; throw e; }
      setOnline(false);
      const e = new Error('Dafür brauchst du Internet. Bitte später noch einmal versuchen.'); e.offline = true; throw e;
    } finally { clearTimeout(timer); }
    setOnline(true);
    if (!r.ok) {
      const e = new Error(data.error || 'Das hat nicht geklappt.'); e.status = r.status;
      if (r.status === 401 && !path.startsWith('/api/auth/')) { S.needLogin = true; changed(); }
      throw e;
    }
    return data;
  }

  // ---------- Warteschlange ----------
  // Jede Buchung wird zuerst auf dem Handy gesichert und dann gesendet. Der Schlüssel verhindert Doppelbuchungen,
  // auch wenn die Antwort des Servers unterwegs verloren geht.
  const mine = q => S.home && q.company_id === S.home.company.id && q.user_id === S.home.user.id;
  const loadQueue = async () => { S.queue = await tx('queue', 'readonly', s => s.getAll()); };
  const waiters = new Map();

  async function book(type, body, label) {
    const item = { key: uuid(), type, body, label, at: new Date().toISOString(), company_id: S.home.company.id, user_id: S.home.user.id };
    try { item.id = await tx('queue', 'readwrite', s => s.add(item)); }
    catch (_) { throw new Error('Der Speicher des Handys ist voll. Die Buchung wurde nicht gespeichert.'); }
    S.queue.push(item);
    const done = new Promise((ok, no) => waiters.set(item.key, { ok, no }));
    changed();
    // Ohne oder mit sehr langsamem Netz nicht warten lassen: Die Buchung ist gesichert und geht im Hintergrund raus
    if (!S.online) settle(item.key, 'ok', { queued: true }); else setTimeout(() => settle(item.key, 'ok', { queued: true }), 8000);
    flush();
    return done;
  }
  const settle = (key, how, v) => { const w = waiters.get(key); waiters.delete(key); if (w) w[how](v); return !!w; };
  const drop = async item => { await tx('queue', 'readwrite', s => s.delete(item.id)); S.queue = S.queue.filter(x => x.id !== item.id); };

  let running = null, again = false;
  function flush() {
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await (navigator.locks ? navigator.locks.request('cos-queue', pass) : pass()); } while (again);
    })().catch(e => console.error('[warteschlange]', e)).finally(() => { running = null; });
    return running;
  }
  async function pass() {
    await loadQueue(); // ein zweites Fenster kann inzwischen gesendet haben
    let sent = 0, stop = '';
    for (const item of S.queue.filter(q => mine(q) && !q.error)) {
      if (stop) { settle(item.key, 'ok', { queued: true }); continue; }
      try {
        const { id, label, ...msg } = item;
        const r = await api('POST', '/api/app/do', msg, item.type === 'photo' ? 90000 : 20000);
        await drop(item); sent++;
        settle(item.key, 'ok', r || {});
      } catch (e) {
        if (e.offline || e.status >= 500 || [401, 408, 429].includes(e.status)) { stop = 'x'; settle(item.key, 'ok', { queued: true }); continue; }
        // Fachliche Ablehnung: Wer noch davor sitzt, sieht sie sofort im Formular. Nachgereichtes bleibt mit Hinweis stehen.
        if (waiters.has(item.key)) { await drop(item); settle(item.key, 'no', e); }
        else { item.error = e.message; await tx('queue', 'readwrite', s => s.put(item)); }
      }
    }
    if (sent) await refresh().catch(() => {});
    changed();
  }
  const retry = async id => { const it = S.queue.find(x => x.id === id); if (!it) return; delete it.error; await tx('queue', 'readwrite', s => s.put(it)); await flush(); };
  const discard = async id => { const it = S.queue.find(x => x.id === id); if (it) { await drop(it); changed(); } };

  // ---------- Stand laden ----------
  let snapAt = 0;
  async function refresh() {
    const h = await api('GET', '/api/app/home');
    if (S.home && (S.home.company.id !== h.company.id || S.home.user.id !== h.user.id)) { S.snap = null; await kv.del('snap'); snapAt = 0; }
    h.time.loaded = Date.now();
    S.home = h; await kv.set('home', h);
    if (Date.now() - snapAt > 20000) { snapAt = Date.now(); S.snap = await api('GET', '/api/app/snapshot'); await kv.set('snap', S.snap); }
    changed();
  }
  async function start() {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    [S.me, S.home, S.snap] = await Promise.all([kv.get('me'), kv.get('home'), kv.get('snap')]);
    await loadQueue();
    await login();
  }
  // Anmeldung prüfen und Stand holen; ohne Internet reicht der letzte Stand auf dem Handy
  async function login() {
    try { S.me = await api('GET', '/api/me'); S.needLogin = false; await kv.set('me', S.me); }
    catch (e) { if (e.status === 401) return; if (S.me && S.home) { S.needLogin = false; return; } throw e; }
    if (S.me.user.mustChangePw || !S.me.companyId) return;
    await refresh(); flush();
  }
  async function wipe() {
    await kv.clear(); await tx('queue', 'readwrite', s => s.clear());
    Object.assign(S, { me: null, home: null, snap: null, queue: [], needLogin: true }); snapAt = 0;
  }

  // ---------- Gespeicherter Stand plus noch nicht gesendete Buchungen ----------
  const pending = () => S.queue.filter(q => mine(q) && !q.error);
  const NEXT = { pick: 'lieferschein', deliveryNote: 'uebergeben', handover: 'zustellen', delivered: 'fertig', clear: 'fertig' };
  const keepOrders = (t, fn) => { for (const s of t.stops) { s.orders = s.orders.filter(fn); s.done = s.orders.every(x => x.delivered_at); } t.stops = t.stops.filter(s => s.orders.length); };
  function home() {
    if (!S.home) return null;
    const h = structuredClone(S.home); h.tours = h.tours || [];
    for (const { type, body: b, at } of pending()) {
      if (type === 'clock') {
        const t = h.time;
        if (t.state === 'arbeit' && b.action !== 'in') t.workedMs += Math.max(0, new Date(at) - t.loaded);
        if (t.state === 'pause' && b.action === 'in') t.breakMs += Math.max(0, new Date(at) - new Date(t.since));
        t.state = { in: 'arbeit', pause: 'pause', out: 'frei' }[b.action]; t.since = b.action === 'out' ? null : at; t.loaded = +new Date(at);
      }
      if (type === 'tourStart') {
        const t = h.tours.find(x => x.id === b.tour_id), on = new Set(b.orders.map(x => x.id));
        for (const x of h.orders) if (on.has(x.id)) x.step = 'zustellen';
        if (t) { Object.assign(t, { state: 'unterwegs', started_at: at }); keepOrders(t, x => { if (on.has(x.id)) x.step = 'unterwegs'; return on.has(x.id) || !!x.delivered_at; }); }
      }
      if (type === 'delivered' || type === 'tourFail') for (const t of h.tours) {
        keepOrders(t, x => { if (x.id !== b.order_id) return true; x.step = 'zugestellt'; x.delivered_at = at; return type === 'delivered'; });
        if (t.stops.length && t.stops.every(s => s.done)) t.state = 'fertig';
      }
      if (type === 'receive') h.receive = h.receive.filter(p => p.id !== b.po_id);
      const o = NEXT[type] && h.orders.find(x => x.id === b.order_id);
      if (o) o.step = type === 'delivered' && b.lines.some(l => l.damaged || l.missing) ? 'klaeren' : NEXT[type];
    }
    return h;
  }
  function overlayOrder(o) {
    for (const { type, body: b, at } of pending()) {
      if (type === 'tourStart' && o.dn && !o.dn.handed_at && b.orders.some(x => x.id === o.id)) Object.assign(o.dn, { handed_at: at, driver: S.home.user.name, tour: o.tour ? o.tour.no : '' });
      if (type === 'tourFail' && b.order_id === o.id) o.tour = null;
      if (b.order_id !== o.id || !o.pick) continue;
      if (type === 'pick') o.pick.status = 'gepackt';
      if (type === 'deliveryNote' && !o.dn) o.dn = { no: '', packages: o.pick.qty_units, signatures: [] };
      if (type === 'handover' && o.dn) Object.assign(o.dn, { handed_at: at, driver: b.driver, carrier: b.carrier, tour: b.tour });
      if (type === 'delivered' && o.dn) Object.assign(o.dn, { delivered_at: at, received_by: b.received_by, deviation: b.lines.some(l => l.damaged || l.missing) ? 'offen' : '' });
      if (type === 'clear' && o.dn) o.dn.deviation = 'geklaert';
    }
    return o;
  }
  async function order(id) {
    let o;
    try { o = await api('GET', '/api/app/orders/' + id); }
    catch (e) {
      if (!e.offline && !(e.status >= 500)) throw e;
      const s = S.snap && S.snap.orders.find(x => x.id === id);
      if (!s) throw new Error('Dieser Auftrag ist ohne Internet nicht verfügbar.');
      o = structuredClone(s);
    }
    return overlayOrder(o);
  }
  async function article(id) {
    try { return await api('GET', '/api/app/articles/' + id); }
    catch (e) {
      const a = e.offline && S.home.articles.find(x => x.id === id); if (!a) throw e;
      return { ...a, stale: true, lots: S.snap ? S.snap.lots.filter(l => l.article_id === id) : [], barcodes: S.snap ? S.snap.barcodes.filter(b => b.article_id === id).map(b => b.code) : [], purchaseOrders: home().receive.filter(p => p.article_id === id) };
    }
  }
  async function place(id) {
    try { return await api('GET', '/api/app/locations/' + id); }
    catch (e) {
      const l = e.offline && S.home.locations.find(x => x.id === id); if (!l) throw e;
      return { ...l, stale: true, lots: (S.snap ? S.snap.lots : []).filter(x => x.location_id === id).map(x => ({ ...S.home.articles.find(a => a.id === x.article_id), ...x })) };
    }
  }
  async function scan(raw) {
    try { return await api('GET', '/api/app/scan?code=' + encodeURIComponent(raw)); }
    catch (e) {
      if (!e.offline) throw e;
      const p = CosCodes.parseCode(raw), h = S.home, hit = (type, x) => ({ type, id: x.id, code: p.text, batch: p.batch, best_before: p.best_before });
      const eq = v => String(v || '').toUpperCase() === p.text;
      const b = S.snap && S.snap.barcodes.find(x => x.code === p.text), a = b ? { id: b.article_id } : h.articles.find(x => eq(x.sku));
      if (a) return hit('article', a);
      const l = h.locations.find(x => eq(x.code)); if (l) return hit('location', l);
      const po = h.receive.find(x => eq(x.no)); if (po) return { ...hit('po', po), status: 'offen' };
      const o = (S.snap ? S.snap.orders : []).find(x => eq(x.no) || eq(x.pick && x.pick.no) || eq(x.dn && x.dn.no)) || h.orders.find(x => eq(x.no)); if (o) return hit('order', o);
      return { type: 'unknown', id: null, code: p.text, offline: true };
    }
  }

  window.addEventListener('online', () => { setOnline(true); flush(); refresh().catch(() => {}); });
  window.addEventListener('offline', () => setOnline(false));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.home && !S.needLogin) { flush(); refresh().catch(() => {}); } });
  setInterval(() => { if (S.home && !S.needLogin && !document.hidden) { if (pending().length || !S.online) flush().then(() => { if (!S.online) refresh().catch(() => {}); }); } }, 20000);
  setInterval(() => { if (S.home && !S.needLogin && !document.hidden && S.online) refresh().catch(() => {}); }, 60000);

  window.CosStore = { S, kv, api, book, flush, retry, discard, refresh, start, login, wipe, home, order, article, place, scan, mine, pending };
})();
