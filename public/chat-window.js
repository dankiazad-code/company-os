(function () {
  var root = document.getElementById("chat"), log = document.getElementById("log"), ask = document.getElementById("ask"), q = document.getElementById("q");
  var url = "/api/public/chat/" + encodeURIComponent(root.getAttribute("data-key"));
  var history = [], busy = false, sent = false;

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function add(n) { log.appendChild(n); log.scrollTop = log.scrollHeight; return n; }
  function dropChips() { log.querySelectorAll(".chips").forEach(function (c) { c.remove(); }); }
  function chips(list, offer) {
    var box = el("div", "chips");
    (list || []).forEach(function (t) { var b = el("button", "", t); b.type = "button"; b.addEventListener("click", function () { send(t); }); box.appendChild(b); });
    if (offer && !sent && !log.querySelector(".contact")) { var c = el("button", "main", "Kontaktdaten hinterlassen"); c.type = "button"; c.addEventListener("click", contact); box.appendChild(c); }
    if (box.children.length) add(box);
  }
  function post(path, body) {
    return fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .catch(function () { throw new Error("Keine Verbindung. Bitte versuchen Sie es gleich noch einmal."); })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || "Das hat nicht geklappt. Bitte versuchen Sie es noch einmal."); return j; }); });
  }
  function send(text) {
    text = text.trim(); if (!text || busy) return;
    busy = true; dropChips(); add(el("div", "msg me", text)); q.value = "";
    history.push({ role: "user", text: text });
    var wait = add(el("div", "msg bot wait", "schreibt …"));
    post("", { messages: history.slice(-12) }).then(function (r) {
      wait.remove(); history.push({ role: "assistant", text: r.text }); add(el("div", "msg bot", r.text)); chips(r.chips, r.offer);
    }).catch(function (e) { history.pop(); wait.remove(); add(el("div", "msg bot bad", e.message)); q.value = text; })
      .then(function () { busy = false; });
  }
  function contact() {
    dropChips();
    var f = document.getElementById("contact").content.firstElementChild.cloneNode(true), err = f.querySelector(".err");
    add(f); f.elements.name.focus();
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var d = {}; new FormData(f).forEach(function (v, k) { d[k] = String(v).trim(); });
      d.consent = f.elements.consent.checked; d.messages = history.slice(-12);
      err.textContent = !d.name ? "Bitte Ihren Namen angeben." : !d.email && !d.phone ? "Bitte E-Mail oder Telefon angeben." : !d.consent ? "Bitte bestätigen Sie die Einwilligung." : "";
      if (err.textContent) return;
      var b = f.querySelector("button"); b.disabled = true;
      post("/lead", d).then(function (r) {
        sent = true; f.remove();
        add(el("div", "msg bot ok", "Vielen Dank! Ihre Anfrage ist eingegangen" + (r.no ? " (Nr. " + r.no + ")" : "") + ". Wir melden uns bei Ihnen."));
        try { window.parent.postMessage({ cos: "lead" }, location.origin); } catch (_) {}
      }).catch(function (x) { err.textContent = x.message; b.disabled = false; });
    });
  }

  ask.addEventListener("submit", function (e) { e.preventDefault(); send(q.value); });
  if (window.parent !== window && /[?&]w=1/.test(location.search)) {
    var close = document.getElementById("close"), bye = function () { window.parent.postMessage({ cosChat: "close" }, "*"); };
    close.hidden = false; close.addEventListener("click", bye);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") bye(); });
    q.focus();
  }
  add(el("div", "msg bot", root.getAttribute("data-greeting")));
  chips(JSON.parse(root.getAttribute("data-chips") || "[]"));
})();
