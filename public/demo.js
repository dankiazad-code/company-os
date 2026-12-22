"use strict";
const go = document.getElementById("go"), err = document.getElementById("err"), label = go.textContent;
go.addEventListener("click", async () => {
  go.disabled = true; go.textContent = "Wird vorbereitet …"; err.hidden = true;
  try {
    const r = await fetch("/api/demo-visit", { method: "POST", credentials: "same-origin", headers: { "X-COS": "1", "Content-Type": "application/json" }, body: JSON.stringify({ key: location.pathname.split("/")[2] }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Das hat nicht geklappt. Bitte noch einmal versuchen.");
    location.href = "/#lager";
  } catch (e) { err.textContent = e instanceof TypeError ? "Keine Verbindung. Bitte Internet prüfen." : e.message; err.hidden = false; go.disabled = false; go.textContent = label; }
});
