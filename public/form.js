(function () {
  var wrap = document.querySelector(".wrap"), f = document.getElementById("f"), msg = document.getElementById("msg");
  var key = wrap.getAttribute("data-key");
  f.addEventListener("submit", function (e) {
    e.preventDefault();
    var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
    d.consent = f.consent.checked;
    msg.className = "msg";
    if (!String(d.name || "").trim()) { msg.textContent = "Bitte Ihren Namen angeben."; msg.className = "msg bad"; return; }
    if (!String(d.email || "").trim() && !String(d.phone || "").trim()) { msg.textContent = "Bitte E-Mail oder Telefon angeben, damit wir Sie erreichen."; msg.className = "msg bad"; return; }
    if (!d.consent) { msg.textContent = "Bitte bestätigen Sie die Einwilligung."; msg.className = "msg bad"; return; }
    var btn = f.querySelector("button"); btn.disabled = true; msg.textContent = "Wird gesendet …";
    fetch("/api/public/lead/" + encodeURIComponent(key), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) throw new Error(x.j.error || "Fehler");
        f.reset(); msg.textContent = "Vielen Dank! Ihre Anfrage ist bei uns eingegangen" + (x.j.no ? " (Nr. " + x.j.no + ")" : "") + ". Wir melden uns schnell.";
        msg.className = "msg ok";
        try { if (window.parent !== window) window.parent.postMessage({ cos: "lead" }, location.origin); } catch (_) {}
      })
      .catch(function (err) { msg.textContent = err.message === "Failed to fetch" ? "Keine Verbindung. Bitte später erneut versuchen." : err.message; msg.className = "msg bad"; })
      .then(function () { btn.disabled = false; });
  });
})();
