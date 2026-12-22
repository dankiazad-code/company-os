'use strict';
// Kamera: Barcodes lesen, Fotos verkleinern, Unterschriften aufnehmen. Alles passiert auf dem Handy, nichts geht an fremde Dienste.
(function () {
  let engine = null;
  const loadEngine = () => engine || (engine = new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = '/app/vendor/zxing_reader.js'; s.onload = ok; s.onerror = no; document.head.append(s);
  }).then(() => ZXingWASM.prepareZXingModule({ overrides: { locateFile: () => '/app/vendor/zxing_reader.wasm' }, fireImmediately: true }))
    .catch(e => { engine = null; throw e; }));
  const FORMATS = ['EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'Code128', 'Code39', 'ITF', 'QRCode', 'DataMatrix'];

  let audio = null;
  function beep(good) {
    if (navigator.vibrate) navigator.vibrate(good ? 60 : [80, 60, 80]);
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = good ? 1100 : 300; g.gain.value = 0.12; o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + (good ? 0.09 : 0.3));
    } catch (_) {}
  }

  // onCode bekommt den gelesenen Text und liefert { close, good, text }
  let current = null;
  function close() { if (current) current.end(); }
  function open({ title, onCode }) {
    close(); document.getElementById('toast').textContent = '';
    const el = document.createElement('div');
    el.className = 'scan'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', title);
    el.innerHTML = `<video playsinline muted autoplay></video><div class="scan-frame"></div>
      <div class="scan-top"><b></b><button type="button" class="icon" data-light hidden aria-label="Licht">Licht</button><button type="button" class="icon" data-close aria-label="Schließen">✕</button></div>
      <div class="scan-bottom"><p class="scan-msg" role="status" aria-live="assertive">Kamera startet …</p>
      <form><input name="code" autocomplete="off" autocapitalize="characters" enterkeyhint="go" placeholder="Oder Nummer eintippen" aria-label="Nummer eintippen"><button class="btn primary">OK</button></form></div>`;
    el.querySelector('b').textContent = title;
    document.body.append(el);
    const video = el.querySelector('video'), msg = el.querySelector('.scan-msg'), light = el.querySelector('[data-light]');
    const me = current = { alive: true, end() { if (!me.alive) return; me.alive = false; if (me.stream) me.stream.getTracks().forEach(t => t.stop()); el.remove(); if (current === me) current = null; } };
    const say = (t, cls = '') => { msg.textContent = t; msg.className = 'scan-msg ' + cls; };
    let busy = false, last = '', camCode = '', camAt = 0;
    async function take(text) {
      busy = true;
      try {
        const r = (await onCode(text)) || { close: true, good: true };
        if (!r.quiet) beep(r.good);
        if (r.close) return me.end();
        say(r.text, r.good ? 'good' : 'bad');
      } catch (e) { beep(false); say(e.message, 'bad'); }
      finally { last = ''; busy = false; }
    }
    el.querySelector('[data-close]').onclick = () => me.end();
    el.querySelector('form').onsubmit = e => { e.preventDefault(); const i = e.target.code, v = i.value.trim(); if (v && !busy) { i.value = ''; take(v); } };

    (async () => {
      try {
        if (!navigator.mediaDevices) throw Object.assign(new Error(), { name: 'NotFoundError' });
        const [stream] = await Promise.all([navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } })]);
        if (!me.alive) return stream.getTracks().forEach(t => t.stop());
        me.stream = stream; video.srcObject = stream; await video.play();
        const track = stream.getVideoTracks()[0], cap = track.getCapabilities ? track.getCapabilities() : {};
        if (cap.torch) { let on = false; light.hidden = false; light.onclick = () => { on = !on; track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {}); }; }
        if (cap.focusMode && cap.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      } catch (e) {
        if (me.alive) say(e.name === 'NotAllowedError' ? 'Die Kamera ist gesperrt. Bitte in den Einstellungen des Browsers erlauben oder die Nummer eintippen.' : 'Keine Kamera gefunden. Bitte die Nummer eintippen.', 'bad');
        return;
      }
      try { await loadEngine(); } catch (_) { return say('Der Barcode-Leser ist noch nicht geladen. Bitte einmal mit Internet öffnen oder die Nummer eintippen.', 'bad'); }
      if (!me.alive) return;
      say('Barcode in den Rahmen halten.');
      const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
      while (me.alive) {
        await new Promise(ok => setTimeout(ok, 90));
        if (busy || !video.videoWidth || document.hidden) continue;
        const w = video.videoWidth, h = video.videoHeight, k = Math.min(1, 1280 / Math.max(w, h));
        cv.width = w * k; cv.height = h * k; cx.drawImage(video, 0, 0, cv.width, cv.height);
        let r = [];
        try { r = await ZXingWASM.readBarcodes(cx.getImageData(0, 0, cv.width, cv.height), { formats: FORMATS, tryHarder: true, maxNumberOfSymbols: 1, textMode: 'Plain' }); } catch (_) {}
        const hit = r.find(x => x.isValid && x.text);
        if (!hit || !me.alive || busy) { if (!hit) last = ''; continue; }
        // GS1-Kennung mitgeben, damit Charge und MHD gelesen werden
        const text = (/^\](C1|d2|Q3|e0)$/.test(hit.symbologyIdentifier) ? hit.symbologyIdentifier : '') + hit.text;
        if (text === camCode && Date.now() - camAt < 1500) { camAt = Date.now(); continue; } // derselbe Karton ist noch im Bild
        if (text !== last) { last = text; continue; } // erst nach zwei gleichen Lesungen gilt der Code
        await take(text); camCode = text; camAt = Date.now();
      }
    })();
    return me;
  }

  // Alle lesbaren Barcodes auf einem Foto: [[Text, Anzahl]]. Derselbe Barcode auf mehreren Kartons zählt je Karton.
  async function codes(file) {
    const [bmp] = await Promise.all([createImageBitmap(file, { imageOrientation: 'from-image' }), loadEngine()]);
    const k = Math.min(1, 4000 / Math.max(bmp.width, bmp.height)), cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close();
    // Zwei Durchgänge in verschiedener Größe finden mehr. Gezählt wird der bessere je Barcode, nie die Summe.
    const best = new Map();
    for (const s of [1, 0.6]) {
      let im = cv;
      if (s < 1) { im = document.createElement('canvas'); im.width = Math.round(cv.width * s); im.height = Math.round(cv.height * s); im.getContext('2d', { willReadFrequently: true }).drawImage(cv, 0, 0, im.width, im.height); }
      const r = await ZXingWASM.readBarcodes(im.getContext('2d').getImageData(0, 0, im.width, im.height), { formats: FORMATS, tryHarder: true, maxNumberOfSymbols: 255, textMode: 'Plain' }), n = new Map();
      for (const x of r) if (x.isValid && x.text) { const t = (/^\](C1|d2|Q3|e0)$/.test(x.symbologyIdentifier) ? x.symbologyIdentifier : '') + x.text; n.set(t, (n.get(t) || 0) + 1); }
      for (const [t, k2] of n) best.set(t, Math.max(k2, best.get(t) || 0));
    }
    return [...best];
  }

  async function shrink(file, max = 1600) {
    const url = URL.createObjectURL(file);
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
      if (!bmp) throw new Error('Dieses Bildformat kann nicht gelesen werden. Bitte direkt mit der Kamera aufnehmen.');
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), cv = document.createElement('canvas');
      cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(bmp, 0, 0, cv.width, cv.height);
      bmp.close();
      return cv.toDataURL('image/jpeg', 0.8); // neu gezeichnet: Standort und Gerätedaten aus dem Foto fallen weg
    } finally { URL.revokeObjectURL(url); }
  }

  // Unterschriftsfeld: el ist ein <canvas>, Ergebnis über el.signature()
  function signature(cv) {
    const W = 900, H = 360, cx = cv.getContext('2d');
    let strokes = 0, len = 0, p = null;
    const reset = () => { cv.width = W; cv.height = H; cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, H); cx.lineWidth = 5; cx.lineCap = cx.lineJoin = 'round'; cx.strokeStyle = '#14171c'; strokes = len = 0; };
    reset();
    const at = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
    cv.addEventListener('pointerdown', e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); p = at(e); strokes++; });
    cv.addEventListener('pointermove', e => { if (!p) return; const n = at(e); cx.beginPath(); cx.moveTo(...p); cx.lineTo(...n); cx.stroke(); len += Math.hypot(n[0] - p[0], n[1] - p[1]); p = n; });
    for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, () => { p = null; });
    cv.clear = reset;
    cv.signature = () => (strokes && len > 80 ? cv.toDataURL('image/png') : ''); // ein Tippen ist keine Unterschrift
  }

  window.CosScan = { open, close, beep, shrink, codes, signature, get active() { return !!current; } };
})();
