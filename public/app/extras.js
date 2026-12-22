'use strict';
// Ausbau der Handy-App: Ware per Foto zählen, Wege im Lager, Team-Chat, Stempelstellen. app.js bindet diese Ansichten ein.
window.CosExtras = function ({ st, S, kv, api, $, $$, esc, ic, row, list, field, err, toast, sheet, ask, go, draw, book, owner, unit, fmtD, fmtT, clockCard, current }) {
  const V = {};

  // ---------- Ware per Foto erkennen und zählen ----------
  const photoBtn = label => `<label class="btn big" style="margin-top:10px">${ic('photo')}<span>${label}</span><input type="file" accept="image/*" capture="environment" hidden data-count></label>`;
  const HIDDEN = '<p class="muted small" style="margin-top:10px">Verdeckte Kartons sieht kein Foto. Bitte die Zahl prüfen, bevor du sie übernimmst.</p>';
  // art = erwarteter Artikel (oder null), take = bekommt die übernommene Zahl
  async function evaluate(file, art, take) {
    toast('Foto wird ausgewertet …', 20000);
    let codes = [], failed = false;
    try { codes = await CosScan.codes(file); } catch (_) { failed = true; }
    const by = new Map(), other = new Map();
    for (const [text, n] of codes) {
      const r = await st.scan(text).catch(() => null);
      if (r && r.type === 'article') by.set(r.id, (by.get(r.id) || 0) + n); else if (!r || r.type === 'unknown') other.set(text, n);
    }
    const items = [...by].map(([id, n]) => ({ a: S.home.articles.find(x => x.id === id), article_id: id, n })).filter(x => x.a).map(x => ({ article_id: x.article_id, name: x.a.name, unit: x.a.unit, count: x.n, sure: true }));
    const ai = S.home.photoAi || {};
    $('#toast').textContent = '';
    const line = (x, i, how) => { const wrong = art && x.article_id !== art.id; return `<div class="pick ${wrong ? '' : 'now'}"><div class="pick-head"><b>${esc(x.name)}</b><span class="qty num">${esc(unit(x.count, x))}</span></div><p class="muted">${how}${wrong ? ' · nicht die erwartete Ware' : ''}</p>${take && !wrong ? `<div class="btns"><button class="btn primary" type="button" data-v="take:${i}">${x.count} übernehmen</button></div>` : !take && x.article_id ? `<div class="btns"><button class="btn" type="button" data-v="open:${x.article_id}">Artikel öffnen</button></div>` : ''}</div>`; };
    const aiBtn = ai.on ? (S.online ? `<div class="btns"><button class="btn big" type="button" data-v="ai">Ohne Barcode zählen lassen (KI)</button></div><p class="muted small" style="margin-top:8px">Dafür geht das Foto an den KI-Dienst Anthropic in den USA. Bitte keine Personen fotografieren.</p>` : '<p class="muted small">Zählen ohne Barcode braucht Internet.</p>') : '';
    let rows = items, v = await sheet(`<h1>${items.length ? 'Gelesene Etiketten' : 'Kein bekanntes Etikett gelesen'}</h1>${items.map((x, i) => line(x, i, 'Lesbare Barcodes auf dem Foto')).join('')}
      ${other.size ? `<p class="muted">Etiketten ohne Zuordnung zu einem Artikel: ${[...other.values()].reduce((a, b) => a + b, 0)}</p>` : ''}
      ${items.length ? HIDDEN : `<p class="muted">${failed ? 'Das Foto oder der Barcode-Leser konnte nicht geladen werden.' : 'Etiketten müssen zur Kamera zeigen und scharf sein.'}</p>`}${aiBtn}<div class="btns"><button class="btn" type="button" data-v="">Von Hand zählen</button></div>`);
    if (v === 'ai') {
      let r;
      try {
        toast('Die KI zählt. Das dauert einige Sekunden …', 90000);
        r = await api('POST', '/api/app/count', { image: await CosScan.shrink(file, 1400), article_id: art ? art.id : null }, 100000);
      } catch (e) { return toast(e.message, 7000); } finally { if (r) $('#toast').textContent = ''; }
      rows = r.items;
      v = await sheet(`<h1>${rows.length ? 'Vorschlag der KI' : 'Keine Ware erkannt'}</h1>${rows.map((x, i) => line(x, i, x.sure ? 'Klar erkennbar' : 'Unsicher, bitte nachzählen')).join('')}
        ${r.hint ? `<p>${esc(r.hint)}</p>` : ''}${rows.length ? `<div class="card warn" style="margin-top:12px"><p>${r.hidden ? 'Dahinter oder darunter kann noch mehr stehen. ' : ''}Die KI verzählt sich, besonders bei Stapeln. Bitte die Zahl prüfen.</p></div>` : ''}<div class="btns"><button class="btn" type="button" data-v="">Von Hand zählen</button></div>`);
    }
    if (!v) return;
    const [what, arg] = v.split(':');
    if (what === 'open') go('#artikel/' + arg); else if (what === 'take') take(rows[arg].count);
  }
  const mountCount = (root, art, take) => $$('[data-count]', root).forEach(i => { i.onchange = async () => { const f = i.files[0]; i.value = ''; if (f) try { await evaluate(f, art, take); } catch (e) { toast(e.message); } }; });

  V.zaehlen = () => {
    const ai = S.home.photoAi || {};
    return { title: 'Ware per Foto zählen', html: `<div class="card"><p>Fotografiere die Ware so, dass alle Etiketten zur Kamera zeigen. Das Handy liest alle Barcodes auf einmal und zählt sie. Das funktioniert auch ohne Internet.</p></div>${photoBtn('Ware fotografieren')}
      <p class="muted" style="margin-top:16px">${ai.on ? 'Ware ohne Barcode kann die KI erkennen und zählen. Du entscheidest nach dem Foto, ob es dafür verschickt wird.' : `Erkennen ohne Barcode ist ausgeschaltet.${owner() ? ' Einschalten kannst du es unter „Mehr“.' : ''}`}</p>`,
      mount: root => mountCount(root, null, null) };
  };

  // ---------- Wege im Lager ----------
  const codeOf = id => (S.home.locations.find(l => l.id === id) || {}).code || '?';
  const metres = (plan, steps) => { const m = steps * plan.m; return m < 1 ? 'direkt daneben' : `etwa ${Math.round(m)} m`; };
  const pretty = n => String(n).replace('.', ',');
  function planSvg(plan, { legs = [], marks = [], edit = false, target = null } = {}) {
    const cells = new Map(), F = 10;
    for (const id in plan.places) { const k = plan.places[id].join(); cells.set(k, [...(cells.get(k) || []), id]); }
    const box = ([x, y], cls, extra = '') => `<rect class="${cls}" x="${x * F + 0.4}" y="${y * F + 0.4}" width="${F - 0.8}" height="${F - 0.8}" rx="1.2" ${extra}/>`;
    const out = [];
    for (const b of plan.blocks) out.push(box(b, 'p-block'));
    for (const [k, ids] of cells) {
      const c = k.split(',').map(Number), t = codeOf(ids[0]) + (ids.length > 1 ? '+' + (ids.length - 1) : ''), n = marks.findIndex(m => m.includes(ids[0]));
      out.push(box(c, `p-shelf ${ids.includes(target) || n === 0 ? 'on' : n > 0 ? 'next' : ''}`), `<text class="${ids.includes(target) || n === 0 ? 'on' : ''}" x="${c[0] * F + F / 2}" y="${c[1] * F + F / 2}" font-size="${Math.min(3.8, 8.6 / (0.62 * t.length)).toFixed(2)}">${esc(t)}</text>`);
    }
    legs.forEach((l, i) => { if (l.length > 1) out.push(`<polyline class="p-way ${i ? 'later' : ''}" points="${l.map(([x, y]) => `${x * F + 5},${y * F + 5}`).join(' ')}"/>`); });
    out.push(`<circle class="p-start" cx="${plan.start[0] * F + 5}" cy="${plan.start[1] * F + 5}" r="4"/><text class="on" x="${plan.start[0] * F + 5}" y="${plan.start[1] * F + 5}" font-size="2.6">Start</text>`);
    if (legs[0]) { const e = legs[0][legs[0].length - 1]; out.push(`<circle class="p-dot" cx="${e[0] * F + 5}" cy="${e[1] * F + 5}" r="2.2"/>`); }
    if (edit) for (let y = 0; y < plan.h; y++) for (let x = 0; x < plan.w; x++) out.push(`<rect class="p-hit" data-a="cell" data-x="${x}" data-y="${y}" x="${x * F}" y="${y * F}" width="${F}" height="${F}"/>`);
    return `<div class="plan"><svg viewBox="0 0 ${plan.w * F} ${plan.h * F}" ${edit ? `style="width:${plan.w * 38}px;max-width:none"` : ''} role="img" aria-label="${edit ? 'Lagerplan zum Bearbeiten' : 'Lagerplan mit Weg'}">${out.join('')}</svg></div>`;
  }
  // Reihenfolge der offenen Packzeilen ab dem letzten Halt; ohne Plan null
  function way(lines, last, to, at) {
    const plan = S.home.plan; if (!plan || !lines.length) return null;
    const r = CosRoute.route(plan, lines.map(l => l.from_loc), { from: last, to, at });
    if (!r.order.length) return null;
    const pos = id => { const i = r.order.indexOf(id); return i < 0 ? 1e6 : i; };
    const cellOf = id => { const i = r.stops.findIndex(s => s.includes(id)); return i < 0 ? null : r.legs[i][r.legs[i].length - 1]; };
    return { r, plan, cellOf, sort: (a, b) => pos(a.from_loc) - pos(b.from_loc) };
  }
  function wayCard(w, last) {
    const { r, plan } = w, next = r.stops[0];
    return `<div class="card way"><div class="pick-head"><b>${last && plan.places[last] ? 'Weiter' : 'Vom Eingang'} zu ${esc(codeOf(next[0]))}</b><span class="num">${metres(plan, r.legs[0].length - 1)}</span></div>${planSvg(plan, { legs: r.legs, marks: r.stops })}
      <p class="muted small">Noch ${r.stops.length} ${r.stops.length === 1 ? 'Halt' : 'Halte'}, zusammen ${metres(plan, r.steps)}.${r.exact ? '' : ' Bei so vielen Halten ist der Weg kurz, aber nicht immer der allerkürzeste.'}${r.missing.length ? ` Nicht auf dem Plan: ${esc(r.missing.map(codeOf).join(', '))}.` : ''}</p></div>`;
  }
  const wayLink = id => (S.home.plan && S.home.plan.places[id] ? `<a class="btn" href="#weg/${id}">Weg zeigen</a>` : '');
  V.weg = id => {
    const plan = S.home.plan, r = plan && CosRoute.route(plan, [id]);
    if (!r || !r.order.length) return { title: 'Weg', html: `<div class="card"><p>${plan ? 'Dieser Platz steht noch nicht auf dem Lagerplan.' : 'Es gibt noch keinen Lagerplan.'}</p></div>${owner() ? '<div class="btns"><a class="btn primary" href="#lagerplan">Lagerplan bearbeiten</a></div>' : ''}` };
    return { title: 'Weg zu ' + codeOf(id), sub: `Vom Eingang ${metres(plan, r.steps)}`, html: `<div class="card way">${planSvg(plan, { legs: r.legs, target: id })}</div><div class="btns"><a class="btn" href="#platz/${id}">Was liegt dort?</a></div>` };
  };

  let draft = null;
  V.lagerplan = () => {
    if (!owner()) return { title: 'Lagerplan', html: S.home.plan ? `<div class="card way">${planSvg(S.home.plan)}</div>` : '<div class="card"><p>Den Lagerplan legt der Inhaber an.</p></div>' };
    const locs = S.home.locations, co = S.home.company.id;
    if (!locs.length) return { title: 'Lagerplan', html: '<div class="card"><p>Bitte zuerst im Büro Lagerplätze anlegen.</p></div>' };
    if (!draft || draft.co !== co) draft = { co, suggested: !S.home.plan, plan: structuredClone(S.home.plan || CosRoute.suggest(locs)), tool: 'shelf', loc: '' };
    const p = draft.plan, open = () => locs.filter(l => !p.places[l.id]);
    if (!locs.some(l => l.id === draft.loc)) draft.loc = (open()[0] || locs[0]).id;
    const show = () => {
      $('#pl').innerHTML = planSvg(p, { edit: true, target: draft.tool === 'shelf' ? draft.loc : null });
      $('#tools').innerHTML = [['shelf', 'Regal'], ['block', 'Hindernis'], ['start', 'Eingang'], ['clear', 'Leeren']].map(([k, t]) => `<button type="button" data-a="tool" data-v="${k}" aria-pressed="${k === draft.tool}">${t}</button>`).join('');
      $('#pick').hidden = draft.tool !== 'shelf';
      $('#loc').innerHTML = locs.map(l => `<option value="${l.id}" ${l.id === draft.loc ? 'selected' : ''}>${esc(l.code)}${p.places[l.id] ? ' (gesetzt)' : ''}</option>`).join('');
      $('#left').textContent = open().length ? `Noch nicht auf dem Plan: ${open().map(l => l.code).join(', ')}` : 'Alle Lagerplätze sind auf dem Plan.';
    };
    const size = () => { // außerhalb Liegendes fällt weg
      for (const id in p.places) if (p.places[id][0] >= p.w || p.places[id][1] >= p.h) delete p.places[id];
      p.blocks = p.blocks.filter(([x, y]) => x < p.w && y < p.h); p.start = [Math.min(p.start[0], p.w - 1), Math.min(p.start[1], p.h - 1)];
    };
    return { title: 'Lagerplan', html: `${draft.suggested ? '<div class="card warn"><b>Vorschlag aus den Platznamen</b><p>Dein Lager sieht vermutlich anders aus. Bitte Regale und Eingang so setzen, wie sie wirklich stehen, und dann speichern.</p></div>' : ''}
      <p class="muted" style="margin-bottom:8px">Werkzeug wählen und auf ein Feld tippen. Freie Felder sind Laufwege.</p><div class="seg" role="group" aria-label="Werkzeug" id="tools"></div>
      <div id="pick"><label for="loc">Welcher Platz?</label><select id="loc"></select></div><div id="pl" class="plan-edit"></div><p class="muted small" id="left"></p>
      <form data-f="ok"><div class="three"><div>${field('Breite', 'w', `inputmode="numeric" required value="${p.w}"`)}</div><div>${field('Tiefe', 'h', `inputmode="numeric" required value="${p.h}"`)}</div><div>${field('Feld in m', 'm', `inputmode="decimal" required value="${pretty(p.m)}"`)}</div></div>${err}<div class="btns"><button class="btn primary big">Lagerplan speichern</button></div></form>
      <div class="btns"><button class="btn" type="button" data-a="again2">Neu vorschlagen</button>${S.home.plan ? '<button class="btn danger" type="button" data-a="rm">Plan entfernen</button>' : ''}</div>`,
      mount(root) {
        show(); $('#loc').onchange = e => { draft.loc = e.target.value; show(); };
        for (const k of ['w', 'h']) $(`[name=${k}]`, root).onchange = e => { const n = Number(e.target.value); if (!Number.isInteger(n) || n < 3 || n > 30) { toast('Bitte 3 bis 30 Felder.'); e.target.value = p[k]; return; } p[k] = n; size(); show(); };
      },
      on: {
        tool: el => { draft.tool = el.dataset.v; show(); },
        cell: el => {
          const c = [+el.dataset.x, +el.dataset.y], k = c.join(), here = Object.keys(p.places).filter(id => p.places[id].join() === k), isBlock = p.blocks.some(b => b.join() === k), isStart = p.start.join() === k;
          const unblock = () => { p.blocks = p.blocks.filter(b => b.join() !== k); };
          if (isStart && draft.tool !== 'start') return toast('Hier ist der Eingang. Bitte zuerst den Eingang versetzen.');
          if (draft.tool === 'shelf') { unblock(); const first = !p.places[draft.loc]; p.places[draft.loc] = c; if (first && open()[0]) draft.loc = open()[0].id; }
          else if (draft.tool === 'clear') { unblock(); here.forEach(id => delete p.places[id]); }
          else if (here.length) return toast('Hier steht ein Regal. Bitte zuerst leeren.');
          else if (draft.tool === 'block') { if (isBlock) unblock(); else p.blocks.push(c); }
          else { unblock(); p.start = c; }
          show();
        },
        again2: async () => { if (await ask('Neu vorschlagen?', 'Der Plan auf diesem Bildschirm wird ersetzt. Gespeichert wird erst mit „Speichern“.', 'Vorschlagen')) { draft = { co, suggested: true, plan: CosRoute.suggest(locs), tool: 'shelf', loc: '' }; draw(); } },
        rm: async () => { if (!await ask('Plan entfernen?', 'Beim Packen wird dann wieder nach Platznamen sortiert.', 'Entfernen', 'Behalten', true)) return; try { toast((await api('PUT', '/api/app/plan', { plan: null })).message); draft = null; await st.refresh(); go('#mehr'); } catch (e) { toast(e.message); } },
        ok: async f => { p.m = Number(String(f.m).replace(',', '.')); toast((await api('PUT', '/api/app/plan', { plan: p })).message); draft = null; await st.refresh().catch(() => {}); go('#mehr'); },
      } };
  };

  // ---------- Team-Chat ----------
  let chatT = null;
  V.chat = async () => {
    let data = null, stale = false;
    const load = async () => { data = await api('GET', '/api/app/chat'); await kv.set('chat', { co: S.home.company.id, user: S.home.user.id, data }); };
    try { await load(); } catch (e) { if (!e.offline) throw e; stale = true; const c = await kv.get('chat'); data = c && c.co === S.home.company.id && c.user === S.home.user.id ? c.data : { messages: [], more: false, days: 90 }; }
    let older = [], more = data.more;
    const waiting = () => st.pending().filter(q => q.type === 'chat').map(q => ({ id: 0, text: q.body.text, written_at: q.at, created_at: q.at, mine: true, wait: true }));
    const bubbles = () => {
      let day = ''; const seen = new Set();
      return [...older, ...data.messages, ...waiting()].filter(m => !m.id || (!seen.has(m.id) && seen.add(m.id))).map(m => {
        const d = fmtD(m.created_at), late = new Date(m.created_at) - new Date(m.written_at) > 5 * 60e3, head = d !== day ? `<p class="chat-day">${d}</p>` : ''; day = d;
        return `${head}<div class="msg ${m.mine ? 'mine' : ''}">${m.mine ? '' : `<b>${esc(m.by)}</b>`}<p class="pre">${m.deleted ? '<i>Nachricht gelöscht</i>' : esc(m.text)}</p><small>${m.wait ? 'wartet auf Internet' : fmtT(m.created_at) + (late ? `, geschrieben ${fmtD(m.written_at) === d ? '' : fmtD(m.written_at) + ' '}${fmtT(m.written_at)}` : '')}${!m.wait && !m.deleted && (m.mine || owner()) ? ` · <button type="button" data-a="rm" data-id="${m.id}">löschen</button>` : ''}</small></div>`;
      }).join('');
    };
    let last = '';
    const show = (jump) => {
      const el = $('#msgs'); if (!el) return;
      const html = (more ? '<div class="btns" style="margin:0 0 12px"><button class="btn" type="button" data-a="older">Ältere laden</button></div>' : '') + (bubbles() || '<div class="card"><p>Noch keine Nachrichten. Schreib die erste.</p></div>');
      const low = innerHeight + scrollY > document.documentElement.scrollHeight - 120;
      if (html === last && !jump) return;
      el.innerHTML = last = html;
      if (jump || low) scrollTo(0, document.documentElement.scrollHeight);
    };
    const read = async () => {
      const m = data.messages[data.messages.length - 1];
      if (document.hidden || !m || !S.home.chat.unread && m.id <= (read.id || 0)) return;
      read.id = m.id; await api('POST', '/api/app/chat/read', { id: m.id }); S.home.chat.unread = 0; kv.set('home', S.home);
    };
    clearInterval(chatT);
    const tick = async () => {
      if (current() !== 'chat') return clearInterval(chatT);
      if (document.hidden || S.needLogin) return;
      try { await load(); if (!older.length) more = data.more; show(); await read(); } catch (_) { show(); }
    };
    return { title: 'Team-Chat', sub: `Nachrichten werden nach ${data.days} Tagen gelöscht`, html: `${stale ? '<p class="muted">Letzter Stand auf dem Handy</p>' : ''}<div id="msgs" class="msgs" aria-live="polite"></div>
      <form data-f="ok" class="chat-form"><textarea name="text" rows="1" maxlength="1000" required placeholder="Nachricht an alle" aria-label="Nachricht an alle"></textarea><button class="btn primary" aria-label="Senden">${ic('send')}</button></form>`,
      mount() {
        requestAnimationFrame(() => { show(true); read().catch(() => {}); });
        chatT = setInterval(tick, 5000);
        $('.chat-form textarea').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer:fine)').matches) { e.preventDefault(); e.target.form.requestSubmit(); } };
      },
      on: {
        ok: async (f, form) => { const text = f.text.trim(); if (!text) return; form.text.value = ''; const p = st.book('chat', { text }, 'Chat-Nachricht'); setTimeout(() => show(true), 50); try { await p; } catch (e) { form.text.value = text; throw e; } await tick(); show(true); },
        older: async () => { const first = (older[0] || data.messages[0]).id; try { const r = await api('GET', '/api/app/chat?before=' + first); older = [...r.messages, ...older]; more = r.more; show(); } catch (e) { toast(e.message); } },
        rm: async el => { if (!await ask('Nachricht löschen?', 'Der Text ist danach für alle weg.', 'Löschen', 'Behalten', true)) return; const id = +el.dataset.id; try { toast((await api('DELETE', '/api/app/chat/' + id)).message); for (const m of older) if (m.id === id) { m.deleted = true; m.text = ''; } await tick(); } catch (e) { toast(e.message); } },
      } };
  };

  // ---------- Stempeln am Eingang ----------
  V.stempeln = async token => {
    let name = '';
    try { name = (await api('GET', '/api/app/clock-points/by-token/' + encodeURIComponent(token || '-'))).name; } catch (e) { if (!e.offline) throw e; }
    const t = st.home().time, b = (v, l, p) => `<button class="btn ${p ? 'primary' : ''} stamp" type="button" data-a="stamp" data-v="${v}">${l}</button>`;
    if (t.forgotten) return { title: 'Stempeln', tab: 'zeit', html: clockCard(t) };
    return { title: 'Stempeln', sub: name || 'Ohne Internet', tab: 'zeit', html: `<p style="text-align:center;margin:18px 0">${{ frei: 'Du bist nicht eingestempelt.', arbeit: `Eingestempelt seit ${t.since && fmtT(t.since)} Uhr.`, pause: `Pause seit ${t.since && fmtT(t.since)} Uhr.` }[t.state]}</p>
      ${t.state === 'arbeit' ? b('out', 'Gehen', 1) + b('pause', 'Pause') : t.state === 'pause' ? b('in', 'Pause beenden', 1) + b('out', 'Gehen') : b('in', 'Kommen', 1)}`,
      on: { stamp: async el => {
        $$('.stamp').forEach(x => { x.disabled = true; });
        try { await book('clock', { action: el.dataset.v, point: token }, { in: 'Kommen', pause: 'Pause', out: 'Gehen' }[el.dataset.v]); history.replaceState(null, '', '#zeit'); draw(); }
        catch (e) { toast(e.message, 7000); $$('.stamp').forEach(x => { x.disabled = false; }); }
      } } };
  };
  const pointUrl = p => `${location.origin}/app/#stempeln/${p.token}`;
  V.stempelstellen = async () => {
    const { points } = await api('GET', '/api/app/clock-points'), nfc = 'NDEFReader' in window;
    const by = el => points.find(p => p.id === el.dataset.id), again = async fn => { try { toast((await fn()).message, 6000); draw(); } catch (e) { toast(e.message, 6000); } };
    return { title: 'Stempelstellen', tab: 'mehr', html: `<div class="card"><p>Klebe einen NFC-Chip an den Eingang. Wer sein Handy daran hält, landet direkt beim Stempeln. Für Handys ohne NFC gibt es einen Aushang mit QR-Code.</p></div>
      ${points.map(p => `<div class="card"><b>${esc(p.name)}</b><div class="btns">${nfc ? `<button class="btn primary" type="button" data-a="write" data-id="${p.id}">Chip beschreiben</button>` : ''}<a class="btn" target="_blank" href="/stempelstelle/${p.id}">Aushang drucken</a><button class="btn" type="button" data-a="copy" data-id="${p.id}">Adresse kopieren</button></div><div class="btns"><button class="btn" type="button" data-a="renew" data-id="${p.id}">Neue Adresse</button><button class="btn danger" type="button" data-a="rm" data-id="${p.id}">Löschen</button></div></div>`).join('')}
      <form data-f="add">${field('Neue Stempelstelle', 'name', 'required maxlength="60" autocomplete="off" placeholder="z. B. Eingang"')}${err}<div class="btns"><button class="btn primary">Anlegen</button></div></form>
      <p class="muted small" style="margin-top:16px">${nfc ? 'Jeder leere NFC-Chip vom Typ NTAG213 oder größer passt.' : 'Dieses Handy kann keine Chips beschreiben. Das geht mit Chrome auf einem Android-Handy, oder du kopierst die Adresse in eine App zum Beschreiben von NFC-Chips.'} Der Chip vereinfacht das Stempeln, er beweist nicht, dass jemand vor Ort ist: Die Adresse lässt sich auch von woanders öffnen.</p>`,
      on: {
        add: async f => { toast((await api('POST', '/api/app/clock-points', { name: f.name })).message); draw(); },
        copy: async el => { const u = pointUrl(by(el)); try { await navigator.clipboard.writeText(u); toast('Adresse kopiert.'); } catch (_) { sheet(`<h1>Adresse</h1><p style="overflow-wrap:anywhere;user-select:all">${esc(u)}</p><div class="btns"><button class="btn" data-v="">Schließen</button></div>`); } },
        renew: async el => { if (await ask('Neue Adresse?', 'Der alte Chip und der alte Aushang funktionieren danach nicht mehr.', 'Neu erstellen')) again(() => api('POST', `/api/app/clock-points/${el.dataset.id}/renew`, {})); },
        rm: async el => { if (await ask('Stempelstelle löschen?', 'Schon erfasste Zeiten bleiben erhalten.', 'Löschen', 'Behalten', true)) again(() => api('DELETE', '/api/app/clock-points/' + el.dataset.id)); },
        write: async el => {
          const ab = new AbortController(), closed = sheet('<h1>Handy an den Chip halten</h1><p class="muted">Bitte ruhig halten, bis die Bestätigung kommt. Was vorher auf dem Chip stand, wird überschrieben.</p><div class="btns"><button class="btn" data-v="">Abbrechen</button></div>');
          closed.then(() => ab.abort());
          try { await new NDEFReader().write({ records: [{ recordType: 'url', data: pointUrl(by(el)) }] }, { signal: ab.signal }); toast('Der Chip ist beschrieben. Bitte einmal zum Test antippen.', 7000); }
          catch (e) { if (e.name !== 'AbortError') toast({ NotAllowedError: 'NFC ist gesperrt. Bitte im Browser erlauben.', NotSupportedError: 'Dieses Handy hat kein NFC, oder der Chip passt nicht.', NotReadableError: 'NFC ist ausgeschaltet. Bitte in den Einstellungen des Handys einschalten.' }[e.name] || 'Das Beschreiben hat nicht geklappt. Bitte noch einmal versuchen.', 7000); }
          finally { const x = $('#sheet [data-v]'); if (x) x.click(); }
        },
      } };
  };

  // Einträge unter „Mehr“
  const more = () => list([row('#chat', 'Team-Chat', '', S.home.chat && S.home.chat.unread ? `<span class="tag">${S.home.chat.unread}</span>` : ''), ...(owner() ? [row('#lagerplan', 'Lagerplan', 'Für den kürzesten Weg beim Packen'), row('#stempelstellen', 'Stempelstellen', 'NFC-Chip oder QR-Code am Eingang')] : S.home.plan ? [row('#lagerplan', 'Lagerplan')] : [])]);
  const aiRow = toggle => { const a = S.home.photoAi; if (!owner() || !a) return ''; return a.why && !a.wanted ? `<div class="row"><div><b>Foto-Zählung mit KI</b><small>${esc(a.why)} Barcodes auf Fotos zählt das Handy trotzdem.</small></div></div>` : toggle('photoAi', a.wanted, 'Foto-Zählung mit KI', a.why || 'Erkennt Ware ohne Barcode. Kostet Geld je Foto.'); };
  async function setAi(on) {
    if (on && !await ask('Foto-Zählung mit KI einschalten?', 'Fotos zum Zählen und die Artikelliste gehen dann an den KI-Dienst Anthropic in den USA, erst wenn jemand beim Foto auf die KI tippt. Company OS speichert diese Fotos nicht. Jedes Foto kostet geschätzt 2 bis 8 US-Cent, begrenzt durch das Monatslimit.', 'Einschalten')) return;
    toast((await api('PUT', '/api/app/photo-ai', { on })).message); await st.refresh();
  }
  return { V, photoBtn, mountCount, way, wayCard, wayLink, more, aiRow, setAi };
};
