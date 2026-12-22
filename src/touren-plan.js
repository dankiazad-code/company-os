'use strict';
// Rechenkern der Tourenplanung, ohne Datenbank. Alle Zeiten in Minuten seit Mitternacht.
// halt = { id, at: {lat,lng}|null, packages, unload, from, to } (from/to null = jederzeit)
// wagen = { id, cap } (cap null = keine Grenze)
const { leg } = require('./geo');

const RULE = { drivePause: 270, workPause: 360, pause: 45, maxDrive: 540, maxWork: 600 }; // Lenk- und Arbeitszeit: Pause nach 4,5 Std Fahrt oder 6 Std Arbeit, höchstens 9 Std Fahrt und 10 Std Arbeit
const VEHICLE_COST = 60;   // ein weiteres Fahrzeug lohnt sich erst, wenn es eine Stunde Fahrt spart

// Strecken nur einmal rechnen
function legs(depot) {
  const memo = new Map();
  return (a, b) => {
    const p = a ? a.at : depot, q = b ? b.at : depot, k = `${a ? a.id : ''}>${b ? b.id : ''}`;
    let v = memo.get(k);
    if (!v) memo.set(k, v = leg(p, q));
    return v;
  };
}

// Fährt eine Reihenfolge durch und liefert Ankunftszeiten, Pausen und Verstöße
function drive(route, wagen, { start, end, way }) {
  let t = start, sinceDrive = 0, sinceWork = 0, drv = 0, work = 0, brk = 0, km = 0, prev = null, late = 0, firstWait = 0;
  const stops = [];
  const pause = () => { t += RULE.pause; brk += RULE.pause; sinceDrive = 0; sinceWork = 0; };
  const go = min => {
    let left = min;
    while (left > 0) {
      const can = Math.min(RULE.drivePause - sinceDrive, RULE.workPause - sinceWork);
      if (left <= can) { t += left; sinceDrive += left; sinceWork += left; left = 0; }
      else { const d = Math.max(0, can); t += d; left -= d; pause(); }
    }
    drv += min; work += min;
  };
  for (const s of route) {
    const l = way(prev, s);
    go(l.min); km += l.km;
    const arrive = t;
    if (s.from != null && t < s.from) {
      const wait = s.from - t; t = s.from;
      if (!stops.length) firstWait = wait;
      if (wait >= RULE.pause) { sinceDrive = 0; sinceWork = 0; } else sinceWork += wait;
    }
    if (sinceWork + s.unload > RULE.workPause) pause();
    const lateBy = s.to != null && t > s.to ? t - s.to : 0;
    late += lateBy;
    stops.push({ id: s.id, arrive, begin: t, km: l.km, min: l.min, late: lateBy });
    t += s.unload; sinceWork += s.unload; work += s.unload; prev = s;
  }
  if (route.length) { const l = way(prev, null); go(l.min); km += l.km; }
  const load = route.reduce((n, s) => n + s.packages, 0);
  const over = wagen.cap == null ? 0 : Math.max(0, load - wagen.cap);
  const tooLong = Math.max(0, t - end, drv - RULE.maxDrive, work - RULE.maxWork);
  return { stops, back: t, km, drive: drv, work, pause: brk, load, over, late, firstWait, tooLate: Math.max(0, t - end), tooMuch: Math.max(0, drv - RULE.maxDrive, work - RULE.maxWork), ok: !over && !late && tooLong <= 0 };
}

const cost = r => (r.stops.length ? r.drive + VEHICLE_COST + (r.back - r.drive) * 0.01 : 0);

// Startet eine Tour beim ersten Kunden zu früh, fährt sie später los statt dort zu warten
function settle(route, wagen, opt) {
  const r = drive(route, wagen, opt);
  if (r.firstWait < 1) return { ...r, start: opt.start };
  const start = Math.floor(opt.start + r.firstWait), s = drive(route, wagen, { ...opt, start });
  return s.ok || !r.ok ? { ...s, start } : { ...r, start: opt.start };
}

function construct(halte, wagen, opt, weight, from = null, budget = null, rnd = null) {
  const routes = from ? from.map(r => [...r]) : wagen.map(() => []), base = routes.map((r, v) => (r.length ? cost(drive(r, wagen[v], opt)) : 0));
  let open = [...halte];
  const best = new Map(); // Halt → je Wagen billigste Einfügestelle
  const eva = (s, v) => {
    const r = routes[v]; let b = null;
    for (let i = 0; i <= r.length; i++) {
      const x = drive([...r.slice(0, i), s, ...r.slice(i)], wagen[v], opt); if (budget) budget.n--;
      if (x.ok) { const d = cost(x) - base[v]; if (!b || d < b.d) b = { d, i }; }
    }
    return b;
  };
  for (const s of open) best.set(s.id, wagen.map((_, v) => eva(s, v)));
  while (open.length) {
    let pick = null;
    for (const s of open) {
      const o = best.get(s.id).map((b, v) => b && { ...b, v }).filter(Boolean).sort((a, b) => a.d - b.d);
      if (!o.length) continue;
      // Wer die wenigsten Ausweichstellen hat, kommt zuerst dran (Regret)
      const regret = o.length > 1 ? o[1].d - o[0].d : 500, score = rnd && weight === 2 ? rnd(1000) : regret * weight - o[0].d * (1 - weight);
      if (!pick || score > pick.score) pick = { score, s, ...o[0] };
    }
    if (!pick) break;
    routes[pick.v].splice(pick.i, 0, pick.s);
    base[pick.v] = cost(drive(routes[pick.v], wagen[pick.v], opt));
    open = open.filter(s => s !== pick.s);
    for (const s of open) best.get(s.id)[pick.v] = eva(s, pick.v);
  }
  return { routes, open };
}

function improve(routes, wagen, opt, budget) {
  const val = routes.map((r, v) => cost(drive(r, wagen[v], opt)));
  const test = (v, r) => { budget.n--; const x = drive(r, wagen[v], opt); return x.ok ? cost(x) : Infinity; };
  const without = (r, i) => [...r.slice(0, i), ...r.slice(i + 1)], put = (r, i, s) => [...r.slice(0, i), s, ...r.slice(i)];
  const step = () => {
    for (let a = 0; a < routes.length; a++) for (let i = 0; i < routes[a].length; i++) {
      const s = routes[a][i], rest = without(routes[a], i), restCost = rest.length ? test(a, rest) : 0;
      for (let b = 0; b < routes.length; b++) {                         // Halt verschieben
        if (budget.n < 0) return false;
        const target = a === b ? rest : routes[b];
        for (let j = 0; j <= target.length; j++) {
          if (a === b && j === i) continue;
          const nb = put(target, j, s), cb = test(b, nb);
          if (a === b ? cb < val[a] - 0.5 : restCost + cb < val[a] + val[b] - 0.5) {
            if (a !== b) { routes[a] = rest; val[a] = restCost; }
            routes[b] = nb; val[b] = cb; return true;
          }
        }
      }
      for (let b = a; b < routes.length; b++) for (let j = b === a ? i + 1 : 0; j < routes[b].length; j++) {
        if (budget.n < 0) return false;
        if (a === b) {                                                  // Teilstück umdrehen
          const r = [...routes[a].slice(0, i), ...routes[a].slice(i, j + 1).reverse(), ...routes[a].slice(j + 1)], c = test(a, r);
          if (c < val[a] - 0.5) { routes[a] = r; val[a] = c; return true; }
        } else {                                                        // zwei Halte tauschen
          const ra = [...routes[a]], rb = [...routes[b]]; ra[i] = routes[b][j]; rb[j] = s;
          const ca = test(a, ra); if (ca === Infinity) continue;
          const cb = test(b, rb);
          if (ca + cb < val[a] + val[b] - 0.5) { routes[a] = ra; routes[b] = rb; val[a] = ca; val[b] = cb; return true; }
        }
      }
    }
    return false;
  };
  while (budget.n > 0 && step());
  return val.reduce((a, b) => a + b, 0);
}

// Benachbarte Halte herausnehmen und neu einsetzen, solange es besser wird. Zufall mit festem Startwert, damit das Ergebnis wiederholbar ist.
function shake(best, opt, budget, sorted) {
  let seed = 20261;
  const rnd = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const n0 = best.routes.flat().length + best.left.length;
  let use = best.use;
  if (best.left.length && use.length < sorted.length) { use = sorted; best = { ...best, use, routes: sorted.map((_, i) => best.routes[i] || []) }; }
  while (budget.n > 0) {
    const all = best.routes.flat(); if (!all.length) break;
    const mid = best.left.length && rnd(2) ? best.left[rnd(best.left.length)] : all[rnd(all.length)], k = 2 + rnd(Math.max(1, Math.min(12, Math.ceil(n0 * 0.35))));
    const near = [...all].sort((a, b) => opt.way(mid, a).km - opt.way(mid, b).km || (a.id < b.id ? -1 : 1)).slice(0, k), out = new Set(near);
    if (rnd(4) === 0) { const r = best.routes[rnd(best.routes.length)]; if (r.length <= 12) for (const s of r) out.add(s); }
    const { routes, open } = construct([...out, ...best.left], use, opt, [1, 0.5, 0, 2][rnd(4)], best.routes.map(r => r.filter(s => !out.has(s))), budget, rnd); // 2 = zufällige Reihenfolge
    const c = routes.reduce((n, r, v) => n + (r.length ? cost(drive(r, use[v], opt)) : 0), 0);
    if (open.length < best.left.length || (open.length === best.left.length && c < best.c - 0.5)) {
      improve(routes, use, opt, { n: budget.n / 20 });
      best = { routes, left: open, use, c: routes.reduce((n, r, v) => n + (r.length ? cost(drive(r, use[v], opt)) : 0), 0) };
    }
  }
  return best;
}

// Warum passt ein Halt auf keine Tour?
function reason(s, wagen, opt) {
  if (wagen.every(w => w.cap != null && s.packages > w.cap)) return `${s.packages} Packstücke passen in kein ausgewähltes Fahrzeug`;
  const solo = drive([s], { cap: null }, opt);
  if (solo.late) return 'Die Lieferzeit des Kunden ist an diesem Tag nicht zu schaffen';
  if (solo.tooMuch) return 'Hin- und Rückweg sind für einen Arbeitstag zu lang';
  if (solo.tooLate) return 'Die Rückkehr wäre erst nach Feierabend';
  return 'Kein Platz oder keine Zeit mehr auf den ausgewählten Fahrzeugen';
}

function plan({ depot, halte, wagen, start, end }) {
  const opt = { start, end, way: legs(depot) }, sorted = wagen.map((w, i) => ({ ...w, i })).sort((a, b) => (b.cap ?? 1e9) - (a.cap ?? 1e9) || a.i - b.i);
  const todo = [...halte].sort((a, b) => (a.id < b.id ? -1 : 1)); // gleiche Eingabe, gleiches Ergebnis
  const can = todo.filter(s => sorted.some(w => drive([s], w, opt).ok));
  let best = null;
  // Kleine Tage: mit wenigen Fahrzeugen anfangen und mehrere Startlösungen vergleichen
  const small = can.length <= 60, counts = small ? sorted.map((_, i) => i + 1) : [sorted.length], budget = { n: 400e3 / Math.max(1, can.length / 20) };
  for (const n of counts) for (const w of small ? [1, 0.5, 0] : [0.5]) {
    const use = sorted.slice(0, n), { routes, open } = construct(can, use, opt, w), b = { n: budget.n / (small ? counts.length * 3 : 1) };
    const c = improve(routes, use, opt, b);
    const left = open;
    if (!best || left.length < best.left.length || (left.length === best.left.length && c < best.c - 0.5)) best = { routes, left, c, use };
  }
  if (best && can.length > 1) best = shake(best, opt, { n: 250e3 / Math.max(1, can.length / 25) }, sorted);
  const tours = best ? best.routes.map((r, v) => ({ wagen: best.use[v].id, route: r, ...settle(r, best.use[v], opt) })).filter(t => t.route.length) : [];
  const done = new Set(tours.flatMap(t => t.route.map(s => s.id)));
  return { tours, open: todo.filter(s => !done.has(s.id)).map(s => ({ id: s.id, reason: reason(s, sorted, opt) })) };
}
const optimize = (halte, wagen, { depot, start, end }) => { // eine Tour neu ordnen, ohne Halte wegzulassen
  const opt = { start, end, way: legs(depot) }, r = [[...halte]];
  const soft = { ...opt }, score = x => { const d = drive(x, wagen, soft); return d.drive + d.late * 50 + d.tooLate * 5 + d.tooMuch * 5; };
  // Strafen statt Verbote: Die Tour kann von Hand so zusammengestellt sein, dass nicht alles aufgeht
  let cur = score(r[0]), again = true, n = 60e3;
  while (again && n > 0) {
    again = false;
    for (let i = 0; i < r[0].length && !again; i++) for (let j = 0; j < r[0].length && !again; j++) {
      if (i === j) continue;
      const move = r[0].filter((_, k) => k !== i); move.splice(j, 0, r[0][i]);
      const a = Math.min(i, j), b = Math.max(i, j), flip = [...r[0].slice(0, a), ...r[0].slice(a, b + 1).reverse(), ...r[0].slice(b + 1)];
      for (const x of [move, flip]) { n--; const c = score(x); if (c < cur - 0.5) { cur = c; r[0] = x; again = true; break; } }
    }
  }
  return r[0];
};
const run = (route, wagen, { depot, start, end, fixedStart = false }) => { const opt = { start, end, way: legs(depot) }; return fixedStart ? { ...drive(route, wagen, opt), start } : settle(route, wagen, opt); };

module.exports = { plan, optimize, run, drive, legs, cost, RULE };
