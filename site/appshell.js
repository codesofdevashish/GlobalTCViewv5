/* GlobalTCView app shell: sky themes that follow the local time of day, the settings sheet,
   installing as an app (PWA) with offline support, and the tidy map controls. */
(function () {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const root = document.documentElement;
  const SKY_COLOUR = { dawn: "#f9c9bf", day: "#8fd3ff", dusk: "#3b2a6b", night: "#06122b" };   // phone status bar

  // ------------------------------------------------------------------ sky themes
  const pref = () => { try { return localStorage.getItem("tc-sky") || "auto"; } catch (e) { return "auto"; } };
  const skyNow = () => { const h = new Date().getHours(); return h >= 5 && h < 8 ? "dawn" : h >= 8 && h < 17 ? "day" : h >= 17 && h < 20 ? "dusk" : "night"; };
  function applySky() {
    const p = pref(), t = p === "auto" ? skyNow() : p, theme = t === "dusk" || t === "night" ? "dark" : "light";
    if (root.dataset.sky !== t) root.dataset.sky = t;
    if (root.dataset.theme !== theme) root.dataset.theme = theme;          // the maps and charts listen for this
    const m = $('meta[name="theme-color"]'); if (m) m.content = SKY_COLOUR[t];
    $$('input[name="sky"]').forEach((r) => { r.checked = r.value === p; });
  }
  applySky(); setInterval(applySky, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) applySky(); });
  document.addEventListener("change", (e) => {
    if (e.target.name !== "sky") return;
    try { localStorage.setItem("tc-sky", e.target.value); } catch (err) { /* private mode */ }
    applySky();
  });

  // ------------------------------------------------------------------ settings sheet
  const sheet = $("#settings"), btn = $("#settings-btn");
  function openSheet(open) {
    if (!sheet) return; sheet.hidden = !open; btn.setAttribute("aria-expanded", String(open));
    if (open) { const f = $('input[name="sky"]:checked', sheet) || $("select", sheet); if (f) f.focus(); } else btn.focus();
  }
  if (btn) btn.addEventListener("click", () => openSheet(sheet.hidden));
  const x = $("#settings-x"); if (x) x.addEventListener("click", () => openSheet(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sheet && !sheet.hidden) openSheet(false); });
  document.addEventListener("click", (e) => { if (sheet && !sheet.hidden && !sheet.contains(e.target) && !btn.contains(e.target)) openSheet(false); });

  // ------------------------------------------------------------------ install as an app
  let deferred = null;
  const ib = $("#install-btn"), it = $("#st-install-text");
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const T = (k, fb) => (window.I18N && window.I18N.t ? window.I18N.t(k, {}, fb) : fb);
  function installText() {
    if (!it) return;
    if (standalone) { it.textContent = T("st.installed", "GlobalTCView is installed on this device."); if (ib) ib.hidden = true; return; }
    if (ios) it.textContent = T("st.ios", "On iPhone or iPad: tap Share, then Add to Home Screen.");
  }
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; if (ib) ib.hidden = false; });
  if (ib) ib.addEventListener("click", async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; ib.hidden = true; });
  window.addEventListener("appinstalled", () => { if (ib) ib.hidden = true; });
  installText(); document.addEventListener("langchange", installText);

  // offline support: a service worker keeps the app and the last update (only on https or localhost)
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    const v = (($('link[href^="app.css"]') || {}).href || "").split("v=")[1] || "1";
    window.addEventListener("load", () => navigator.serviceWorker.register(`sw.js?v=${v}`).catch(() => { /* offline support is optional */ }));
  }

  // ------------------------------------------------------------------ map: tidy controls
  function mapTidy() {
    const panel = $("#layers-panel"), tog = $("#ly-toggle");
    if (panel && tog && innerWidth > 900 && !panel.dataset.init) {           // desktop: the layers panel starts open
      panel.dataset.init = "1"; panel.classList.add("open"); tog.setAttribute("aria-expanded", "true");
    }
    const lg = $("#wx-legend");
    if (lg && !lg.dataset.init) {                                             // the legend shows its colour bars; a tap shows the explanations
      lg.dataset.init = "1"; lg.tabIndex = 0; lg.setAttribute("role", "button"); lg.setAttribute("aria-expanded", "false");
      lg.title = T("lg.tap", "Tap for details");
      const flip = () => { const o = !lg.classList.contains("open"); lg.classList.toggle("open", o); lg.setAttribute("aria-expanded", String(o)); };
      lg.addEventListener("click", flip); lg.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });
    }
    if (panel && tog && !tog.dataset.init) {                                  // phones: close the sheet after choosing a layer, so the map shows
      tog.dataset.init = "1";
      panel.addEventListener("change", (e) => {
        if (innerWidth <= 760 && e.target.matches('input[type="radio"]')) setTimeout(() => { panel.classList.remove("open"); tog.setAttribute("aria-expanded", "false"); }, 250);
      });
    }
  }
  mapTidy(); window.addEventListener("hashchange", mapTidy);
})();
