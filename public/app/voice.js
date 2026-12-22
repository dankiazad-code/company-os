'use strict';
// Sprachbefehle deuten (reine Textlogik, dadurch prüfbar). Erkannt wird die Sprache vom Browser.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.CosVoice = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Reihenfolge zählt: „Pause beenden“ vor „Pause“
  const RULES = [
    ['in', /\b(einstempeln|stemp\w* (mich )?ein|arbeitsbeginn|pause (beenden|vorbei|fertig|ende)|weiterarbeiten|ich (komme|bin da))\b/],
    ['out', /\b(ausstempeln|stemp\w* (mich )?aus|feierabend|ich gehe)\b/],
    ['stop', /\b(stopp?|aufhören|mikrofon aus|sprache aus)\b/],
    ['pause', /\bpause\b/],
    ['search', /\b(?:suche?n?|finde|wo (?:ist|sind|liegt|liegen))\b(?: nach)?\s+(.+)/],
    ['order', /\bauftrag\b\D*(\d[\d\s-]*)/],
    ['repeat', /\b(wiederhole\w*|noch ?mal|noch einmal|wie bitte)\b/],
    ['back', /\b(zurück|vorherige\w*)\b/],
    ['damage', /\b(schaden|beschädigt|kaputt|foto)\b/],
    ['scan', /\bscan\w*\b/],
    ['pack', /\b(packen|freihand)\b/],
    ['time', /\b(zeit|zeiten|stunden)\b/],
    ['start', /\b(start(seite)?|aufgaben|was (ist|gibt es) zu tun)\b/],
    ['help', /\b(hilfe|befehle)\b/],
    ['no', /\b(nein|nicht|abbrechen|falsch)\b/],
    ['yes', /\b(ja|genau|richtig|bestätig\w*)\b/],
    ['done', /\b(fertig|erledigt|habe ich|hab ich|weiter|nächste\w*|okay|ok|gepackt)\b/],
  ];
  // \b kennt in JavaScript keine Umlaute, deshalb werden sie vorher ersetzt
  const flat = s => String(s || '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[.,!?;:]/g, ' ').replace(/\s+/g, ' ').trim();
  const rules = RULES.map(([k, re]) => [k, new RegExp(re.source.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss'))]);
  function parse(text) {
    const t = flat(text);
    for (const [cmd, re] of rules) {
      const m = re.exec(t);
      if (!m) continue;
      if (cmd === 'search') { // Suchwort in der ursprünglichen Schreibweise mit Umlauten
        const words = String(text).replace(/[.,!?;:]/g, ' ').trim().split(/\s+/);
        return { cmd, arg: words.slice(-m[1].split(' ').length).join(' ') };
      }
      return { cmd, arg: cmd === 'order' ? m[1].replace(/\D/g, '') : '' };
    }
    return { cmd: '', arg: '' };
  }
  return { parse };
});
