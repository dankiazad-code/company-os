/* Company OS: Chat für die eigene Website. Einbau: <script src="https://…/chat.js" data-key="…" async></script> */
(function () {
  var me = document.currentScript; if (!me) return;
  var key = me.getAttribute("data-key"), base = new URL(me.src).origin;
  if (!key || window.__cosChat) return; window.__cosChat = true;
  // Nur zeigen, wenn die Firma den Chat eingeschaltet hat
  fetch(base + "/api/public/chat/" + encodeURIComponent(key), { credentials: "omit" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (cfg) {
    if (!cfg) return;
    if (document.body) build(cfg); else document.addEventListener("DOMContentLoaded", function () { build(cfg); });
  }).catch(function () {});

  function build(cfg) {
    var host = document.createElement("div"), root = host.attachShadow({ mode: "open" }), frame = null, open = false;
    root.innerHTML = "<style>:host{all:initial}"
      + ".b{position:fixed;right:20px;bottom:20px;z-index:2147483000;display:flex;align-items:center;gap:9px;border:0;border-radius:99px;padding:13px 20px 13px 16px;background:#1f4fd6;color:#fff;font:600 15px/1.2 system-ui,-apple-system,'Segoe UI',sans-serif;cursor:pointer;box-shadow:0 6px 24px rgba(20,23,28,.25)}"
      + ".b:hover{background:#1a43b8}.b:focus-visible{outline:3px solid #fff;outline-offset:-5px}.b[hidden],.w[hidden]{display:none}"
      + ".w{position:fixed;right:20px;bottom:20px;z-index:2147483000;width:380px;height:600px;max-height:calc(100vh - 40px);border-radius:16px;overflow:hidden;box-shadow:0 12px 48px rgba(20,23,28,.3);background:#fff}"
      + ".w iframe{width:100%;height:100%;border:0;display:block}"
      + "@media (max-width:480px){.w{right:0;bottom:0;width:100%;height:100%;height:100dvh;max-height:none;border-radius:0}}</style>"
      + '<button class="b" type="button"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 4.5h16a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1z"/></svg>Fragen?</button><div class="w" hidden></div>';
    var btn = root.querySelector(".b"), win = root.querySelector(".w");
    btn.setAttribute("aria-label", "Chat mit " + cfg.name + " öffnen");
    function toggle(on) {
      open = on; win.hidden = !on; btn.hidden = on;
      if (on && !frame) { frame = document.createElement("iframe"); frame.title = "Chat mit " + cfg.name; frame.src = base + "/c/" + encodeURIComponent(key) + "?w=1"; win.appendChild(frame); }
      if (!on) btn.focus();
    }
    btn.addEventListener("click", function () { toggle(true); });
    window.addEventListener("message", function (e) { if (frame && e.source === frame.contentWindow && e.data && e.data.cosChat === "close") toggle(false); });
    document.addEventListener("keydown", function (e) { if (open && e.key === "Escape") toggle(false); });
    document.body.appendChild(host);
  }
})();
