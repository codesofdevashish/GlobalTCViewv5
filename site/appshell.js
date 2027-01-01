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
  // One tap on Android, Chrome and Edge (the browser's own install prompt); step-by-step help on iPhone/iPad,
  // in other apps' built-in browsers and in browsers without a prompt. No app store needed.
  const T = (k, fb) => (window.I18N && window.I18N.t ? window.I18N.t(k, {}, fb) : fb);
  const ua = navigator.userAgent;
  const ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /android/i.test(ua);
  const inApp = /FBAN|FBAV|Instagram|Line\/|LinkedInApp|Snapchat|Twitter|WhatsApp|; wv\)|GSA\//i.test(ua);
  const phone = ios || android || matchMedia("(pointer: coarse)").matches;
  let installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  let deferred = null;
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
                  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };

  const getBtn = $("#get-app"), sheetA = $("#app-sheet"), banner = $("#app-banner"), toast = $("#app-toast");
  const how = () => installed ? "installed" : deferred ? "prompt" : inApp ? "inapp" : ios ? "ios" : android ? "android" : "desktop";
  function showHow() { if (!sheetA) return; const h = how(); $$(".as-how", sheetA).forEach((el) => { el.hidden = el.dataset.how !== h; }); }
  function refresh() {
    if (getBtn) getBtn.hidden = installed;
    const ib = $("#install-btn"), it = $("#st-install-text");
    if (ib) ib.hidden = installed;
    if (it && installed) it.textContent = T("st.installed", "GlobalTCView is installed on this device.");
    if (installed && banner) banner.hidden = true;
    showHow();
  }
  let lastFocus = null;
  function openApp(open) {
    if (!sheetA) return;
    if (open) { lastFocus = document.activeElement; showHow(); sheetA.hidden = false; requestAnimationFrame(() => sheetA.classList.add("in"));
      const f = $(".as-how:not([hidden]) .btn", sheetA) || $("#as-x"); if (f) f.focus(); }
    else { sheetA.classList.remove("in"); sheetA.hidden = true; if (lastFocus && lastFocus.focus) lastFocus.focus(); }
  }
  async function install() {
    if (!deferred) { openApp(true); return; }
    const d = deferred; deferred = null;
    d.prompt();
    const choice = await d.userChoice.catch(() => ({}));
    if (choice && choice.outcome === "accepted") { openApp(false); if (banner) banner.hidden = true; }
    else showHow();
  }
  function say(msg) { if (!toast) return; toast.textContent = msg; toast.hidden = false; clearTimeout(say.t); say.t = setTimeout(() => { toast.hidden = true; }, 4500); }

  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; refresh(); });
  window.addEventListener("appinstalled", () => {
    installed = true; deferred = null; refresh(); openApp(false);
    say(T("app.toast", "Installed. GlobalTCView is now on your home screen."));
  });
  if (getBtn) getBtn.addEventListener("click", () => openApp(true));
  const ib = $("#install-btn"); if (ib) ib.addEventListener("click", () => { openSheet(false); openApp(true); });
  const go = $("#as-install"); if (go) go.addEventListener("click", install);
  const ax = $("#as-x"); if (ax) ax.addEventListener("click", () => openApp(false));
  if (sheetA) sheetA.addEventListener("click", (e) => { if (e.target === sheetA) openApp(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sheetA && !sheetA.hidden) openApp(false); });
  const cp = $("#as-copy");
  if (cp) cp.addEventListener("click", async () => {
    const url = location.href.split("#")[0];
    try { await navigator.clipboard.writeText(url); say(T("app.copied", "Link copied. Paste it into Safari or Chrome.")); }
    catch (e) { window.prompt("", url); }
  });

  // A small "get the app" card on phones: shown from the second visit (or after a minute), at most once every 14 days.
  const visits = (+store.get("tc-visits") || 0) + 1; store.set("tc-visits", String(visits));
  const snoozed = Date.now() < (+store.get("tc-app-snooze") || 0);
  function offer() {
    if (!banner || installed || snoozed || !phone || (sheetA && !sheetA.hidden)) return;
    if (location.hash === "#map") { window.addEventListener("hashchange", offer, { once: true }); return; }   // keep the map's controls clear
    banner.hidden = false; requestAnimationFrame(() => banner.classList.add("in"));
  }
  if (visits >= 2) setTimeout(offer, 4000); else setTimeout(offer, 60000);
  const snooze = () => { store.set("tc-app-snooze", String(Date.now() + 14 * 864e5)); if (banner) { banner.classList.remove("in"); banner.hidden = true; } };
  const ag = $("#ab-go"); if (ag) ag.addEventListener("click", () => { snooze(); install(); });
  const abx = $("#ab-x"); if (abx) abx.addEventListener("click", snooze);
  if (/[?&]install\b/.test(location.search)) setTimeout(() => openApp(true), 600);   // a shareable link: …/?install
  refresh(); document.addEventListener("langchange", refresh);

  // offline support: a service worker keeps the app and the last update (only on https or localhost)
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    const v = (($('link[href^="app.css"]') || {}).href || "").split("v=")[1] || "1";
    window.addEventListener("load", () => navigator.serviceWorker.register(`sw.js?v=${v}`).catch(() => { /* offline support is optional */ }));
  }
  // ------------------------------------------------------------------ the guide (guidekb.js + guide.js) loads after the page,
  // or at once if its button is pressed first: about 120 kB of code the first screen does not need
  {
    let P = null;
    const add = (name) => new Promise((ok, no) => { const me = (document.querySelector('script[src*="appshell.js"]') || {}).src || "";
      const sc = document.createElement("script"); sc.src = name + (me.includes("?") ? me.slice(me.indexOf("?")) : ""); sc.onload = ok; sc.onerror = no; document.body.append(sc); });
    window.TCGuideLoad = () => P || (P = add("guidekb.js").then(() => add("guide.js")).catch((e) => { P = null; throw e; }));
    const fab = document.getElementById("guide-fab");
    if (fab) fab.addEventListener("click", (e) => { if (window.TCGuide) return; e.stopImmediatePropagation(); window.TCGuideLoad().then(() => fab.click()).catch(() => {}); }, true);
    const idle = () => (window.requestIdleCallback ? requestIdleCallback(() => window.TCGuideLoad().catch(() => {}), { timeout: 4000 }) : setTimeout(() => window.TCGuideLoad().catch(() => {}), 1500));
    if (document.readyState === "complete") idle(); else window.addEventListener("load", idle, { once: true });
  }

  // ------------------------------------------------------------------ map: tidy controls
  function mapTidy() {
    const panel = $("#layers-panel"), tog = $("#ly-toggle");
    if (panel && tog && !panel.dataset.init) {                               // every screen: the map starts clear, Layers opens on demand
      panel.dataset.init = "1"; panel.classList.remove("open"); tog.setAttribute("aria-expanded", "false");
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
