'use strict';
// Kürzester Weg im Lager. Reine Rechenlogik ohne Internet; dieselbe Datei prüft auf dem Server den gespeicherten Plan.
// Der Plan ist ein Raster von oben. Regale und Hindernisse sind nicht begehbar, an ein Regal tritt man von einem freien Nachbarfeld heran.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.CosRoute = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const EXACT = 10; // bis so viele Halte wird garantiert der kürzeste Weg gefunden

  function grid(plan) {
    const { w, h } = plan, at = ([x, y]) => y * w + x, blocked = new Uint8Array(w * h);
    for (const b of plan.blocks) blocked[at(b)] = 1;
    for (const id in plan.places) blocked[at(plan.places[id])] = 1;
    const near = i => { const x = i % w, y = (i - x) / w, r = []; if (y) r.push(i - w); if (x < w - 1) r.push(i + 1); if (y < h - 1) r.push(i + w); if (x) r.push(i - 1); return r; };
    const memo = new Map();
    // Breitensuche: Schritte von einem Feld zu allen anderen
    const from = s => {
      if (memo.has(s)) return memo.get(s);
      const dist = new Int32Array(w * h).fill(-1), prev = new Int32Array(w * h).fill(-1), q = [s]; dist[s] = 0;
      for (let k = 0; k < q.length; k++) for (const n of near(q[k])) if (!blocked[n] && dist[n] < 0) { dist[n] = dist[q[k]] + 1; prev[n] = q[k]; q.push(n); }
      const r = { dist, prev }; memo.set(s, r); return r;
    };
    const path = (a, b) => { const { prev } = from(a), r = [b]; while (r[0] !== a) r.unshift(prev[r[0]]); return r; };
    const start = at(plan.start);
    // Felder, von denen aus man an den Platz kommt und die vom Eingang aus erreichbar sind
    const access = id => (plan.places[id] ? near(at(plan.places[id])).filter(n => !blocked[n] && from(start).dist[n] >= 0) : []);
    return { from, path, start, access, xy: i => [i % w, (i - i % w) / w] };
  }

  // Plätze, die man nicht erreicht (zugestellt oder eingebaut)
  const unreachable = plan => { const g = grid(plan); return Object.keys(plan.places).filter(id => !g.access(id).length); };

  // Weg durch die Halte in fester Reihenfolge: sucht je Halt die beste Seite zum Herantreten
  function walk(g, begin, stops) {
    let layer = [{ cell: begin, cost: 0, back: null }];
    for (const cells of stops) {
      const next = cells.map(cell => { let best = null; for (const p of layer) { const c = p.cost + g.from(p.cell).dist[cell]; if (!best || c < best.cost) best = { cell, cost: c, back: p }; } return best; });
      layer = next;
    }
    const end = layer.reduce((a, b) => (b.cost < a.cost ? b : a)), cells = [];
    for (let p = end; p; p = p.back) cells.unshift(p.cell);
    return { cost: end.cost, cells };
  }

  // Beste Reihenfolge, exakt (Held-Karp über alle Zugangsseiten)
  function exact(g, begin, stops, last) {
    const n = stops.length, nodes = []; stops.forEach((cells, s) => cells.forEach(cell => nodes.push({ s, cell })));
    const N = nodes.length, full = (1 << n) - 1, cost = new Float64Array((full + 1) * N).fill(Infinity), back = new Int32Array((full + 1) * N).fill(-1);
    // Bei gleich langen Wegen gewinnt der, auf dem die Ware früher eingesammelt ist (winziger Aufschlag je noch offenem Halt)
    const EPS = 1e-7, open = m => { let k = n; for (; m; m &= m - 1) k--; return 1 + EPS * k; };
    nodes.forEach((k, i) => { cost[(1 << k.s) * N + i] = g.from(begin).dist[k.cell] * open(0); });
    for (let m = 1; m <= full; m++) for (let i = 0; i < N; i++) {
      const c = cost[m * N + i]; if (c === Infinity) continue;
      const d = g.from(nodes[i].cell).dist, f = open(m);
      for (let j = 0; j < N; j++) { const bit = 1 << nodes[j].s; if (m & bit) continue; const t = (m | bit) * N + j, v = c + d[nodes[j].cell] * f; if (v < cost[t]) { cost[t] = v; back[t] = i; } }
    }
    let best = -1, bc = Infinity;
    for (let i = 0; i < N; i++) { const v = cost[full * N + i] + (last ? Math.min(...last.map(l => g.from(nodes[i].cell).dist[l])) : 0); if (v < bc) { bc = v; best = i; } }
    const order = [];
    for (let m = full, i = best; i >= 0;) { order.unshift(nodes[i].s); const p = back[m * N + i]; m &= ~(1 << nodes[i].s); i = p; }
    return order;
  }
  // Viele Halte: nächstgelegener zuerst, danach verbessern, solange es kürzer wird. Gut, aber nicht garantiert der kürzeste.
  function rough(g, begin, stops, last) {
    const left = new Set(stops.keys()), order = []; let cur = begin;
    while (left.size) { let b = null; for (const s of left) for (const cell of stops[s]) { const d = g.from(cur).dist[cell]; if (!b || d < b.d) b = { s, cell, d }; } order.push(b.s); left.delete(b.s); cur = b.cell; }
    const len = o => walk(g, begin, [...o.map(s => stops[s]), ...(last ? [last] : [])]).cost;
    let best = order, bc = len(order);
    for (let better = true, rounds = 0; better && rounds < 20; rounds++) {
      better = false;
      for (let i = 0; i < best.length - 1; i++) for (let j = i + 1; j < best.length; j++) {
        const o = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)], c = len(o);
        if (c < bc) { best = o; bc = c; better = true; }
      }
    }
    return best;
  }

  // ids: anzulaufende Lagerplätze, at: Feld, auf dem man steht, sonst from: Platz, an dem man steht (sonst Eingang), to: Ziel am Schluss (Versandplatz).
  // Ergebnis: order = Lagerplätze in Laufreihenfolge, legs = je Abschnitt die Felder, steps = Schritte auf dem Raster, missing = nicht im Plan
  function route(plan, ids, { from = null, to = null, at = null } = {}) {
    const g = grid(plan), uniq = [...new Set(ids)], missing = uniq.filter(id => !g.access(id).length);
    // Plätze übereinander im selben Regal sind ein Halt
    const groups = new Map();
    for (const id of uniq) if (!missing.includes(id)) { const k = plan.places[id].join(); groups.set(k, [...(groups.get(k) || []), id]); }
    const list = [...groups.values()], stops = list.map(x => g.access(x[0])), last = to && g.access(to).length ? g.access(to) : null;
    const here = at && from ? g.access(from).filter(c => g.xy(c).join() === at.join()) : [];
    const begins = here.length ? here : from && g.access(from).length ? g.access(from) : [g.start];
    let best = null;
    for (const b of begins) {
      const o = stops.length ? (stops.length <= EXACT ? exact : rough)(g, b, stops, last) : [], r = walk(g, b, [...o.map(s => stops[s]), ...(last ? [last] : [])]);
      if (!best || r.cost < best.cost) best = { ...r, o };
    }
    const legs = best.cells.slice(1).map((c, i) => g.path(best.cells[i], c).map(g.xy));
    return { order: best.o.flatMap(s => list[s]), stops: best.o.map(s => list[s]), legs, steps: best.cost, missing, exact: stops.length <= EXACT };
  }

  // Erster Vorschlag aus den Platznamen: Plätze mit gleichem Anfang (A-01, A-02 …) bilden eine Regalreihe, dazwischen ein Gang.
  // Nur ein Ausgangspunkt zum Anpassen, das echte Lager kennt das Programm nicht.
  function suggest(locations) {
    const rows = new Map(), num = (a, b) => a.code.localeCompare(b.code, 'de', { numeric: true });
    for (const l of [...locations].sort(num)) { const k = l.kind === 'versand' ? '~' : (/^[^\d]*/.exec(l.code)[0] || '#'); rows.set(k, [...(rows.get(k) || []), l]); }
    const lines = []; for (const [, r] of [...rows].sort((a, b) => (a[0] < b[0] ? -1 : 1))) for (let i = 0; i < r.length; i += 18) lines.push(r.slice(i, i + 18));
    const w = Math.max(6, ...lines.map(r => r.length + 2)), h = Math.min(30, lines.length * 2 + 2), places = {};
    lines.forEach((r, y) => r.forEach((l, x) => { if (y * 2 + 1 < h) places[l.id] = [x + 1, y * 2 + 1]; }));
    return { w, h, m: 1, start: [0, h - 1], blocks: [], places };
  }

  // Eingaben prüfen; liefert einen sauberen Plan oder wirft einen Fehler mit deutschem Text
  function clean(p, ids) {
    const bad = t => { throw new Error(t); }, int = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
    if (!p || !int(p.w, 3, 30) || !int(p.h, 3, 30)) bad('Der Plan darf 3 bis 30 Felder breit und hoch sein.');
    const cell = c => Array.isArray(c) && c.length === 2 && int(c[0], 0, p.w - 1) && int(c[1], 0, p.h - 1);
    if (!cell(p.start)) bad('Bitte den Eingang auf dem Plan setzen.');
    if (!(typeof p.m === 'number' && p.m >= 0.3 && p.m <= 20)) bad('Ein Feld muss zwischen 0,3 und 20 Meter groß sein.');
    const known = new Set(ids), places = {}, taken = new Set();
    for (const [id, c] of Object.entries(p.places || {})) if (known.has(id)) { if (!cell(c)) bad('Ein Lagerplatz liegt außerhalb des Plans.'); places[id] = [c[0], c[1]]; taken.add(c.join()); }
    const blocks = [...new Set((Array.isArray(p.blocks) ? p.blocks : []).filter(cell).map(c => c.join()))].filter(k => !taken.has(k)).map(k => k.split(',').map(Number));
    if (taken.has(p.start.join()) || blocks.some(b => b.join() === p.start.join())) bad('Auf dem Eingang steht ein Regal oder Hindernis.');
    return { w: p.w, h: p.h, m: Math.round(p.m * 10) / 10, start: [...p.start], blocks, places };
  }

  return { route, suggest, clean, unreachable, EXACT };
});
