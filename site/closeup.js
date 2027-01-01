/* GlobalTCView: the close-up map. Zooming in on the live map's 3D globe hands over to this view (or open it from Layers):
   a MapLibre GL JS globe with real 3D terrain, OpenStreetMap streets, place names and 3D buildings, satellite imagery and a sky,
   with the live map's own colour layer and moving wind lines drawn on top. The live map's Layers panel, height slider and time bar
   stay above it and drive it. Zooming far out returns to the 3D globe.
   Everything here is free and needs no key: OpenFreeMap (vector tiles, style, fonts), AWS Terrain Tiles (elevation),
   Sentinel-2 cloudless by EOX (imagery, non-commercial use with attribution). MapLibre GL JS (BSD-3) is in vendor/maplibre.
   This file and MapLibre load only when the close-up view is first opened. */
(function () {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const T = (k, en, v = {}) => { let x = (window.I18N && window.I18N.lang === "hi" && window.I18N.t(k, v, "")) || en; for (const [a, b] of Object.entries(v)) x = x.split(`{${a}}`).join(b); return x; };
  const LITE = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);
  const STYLE = "https://tiles.openfreemap.org/styles/liberty";
  const TERRAIN = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
  const S2 = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg";
  const ATTR_TERRAIN = '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">AWS Terrain Tiles</a>';
  const ATTR_S2 = '<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless - https://s2maps.eu</a> by <a href="https://eox.at" target="_blank" rel="noopener">EOX IT Services GmbH</a> (contains modified Copernicus Sentinel data 2024)';
  const EXIT_ZOOM = 2.6;                                  // zoom out past this to return to the 3D globe
  let ui = null, map = null, O = null, ready = null, satOn = true, wxKey = "", painted = null, raf = 0, moving = false, closing = false, loaded = false, entering = false;

  // ---------------------------------------------------------------- MapLibre, loaded once on demand
  function loadLib() {
    if (window.maplibregl) return Promise.resolve();
    if (ready) return ready;
    const me = (document.querySelector('script[src*="shell.js"]') || {}).src || "", v = me.includes("?") ? me.slice(me.indexOf("?")) : "";
    ready = new Promise((ok, no) => {
      const l = document.createElement("link"); l.rel = "stylesheet"; l.href = `vendor/maplibre/maplibre-gl.css${v}`; document.head.append(l);
      const s = document.createElement("script"); s.src = `vendor/maplibre/maplibre-gl.js${v}`; s.onload = ok; s.onerror = () => { ready = null; no(new Error("maplibre")); }; document.head.append(s);
    });
    return ready;
  }

  // ---------------------------------------------------------------- the panel
  function shell(host) {
    if (ui) return ui;
    const box = document.createElement("section");
    box.className = "cu"; box.hidden = true; box.setAttribute("aria-label", T("cu.aria", "Close-up map with terrain, buildings and weather"));
    box.innerHTML = `
      <div class="cu-map"></div>
      <canvas class="cu-wind" aria-hidden="true"></canvas>
      <div class="cu-bar" role="toolbar" aria-label="${T("cu.tools", "Close-up map")}">
        <button type="button" data-a="globe" class="cu-globe"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg><span>${T("cu.globe", "Back to globe")}</span></button>
        <button type="button" data-a="sat" aria-pressed="true"><span>${T("cu.sat", "Satellite")}</span></button>
        <button type="button" data-a="wx" aria-pressed="true"><span>${T("cu.wx", "Weather")}</span></button>
        <button type="button" data-a="box"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 3 7.5v9L12 21l9-4.5v-9z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/></svg><span>${T("cu.box", "3D clouds")}</span></button>
      </div>
      <p class="cu-msg" aria-live="polite"></p>`;
    host.append(box);
    ui = { box, mapEl: box.querySelector(".cu-map"), cv: box.querySelector(".cu-wind"), msg: box.querySelector(".cu-msg") };
    box.querySelector(".cu-bar").addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return; const a = b.dataset.a;
      if (a === "globe") close(true);
      else if (a === "sat") { satOn = !satOn; b.setAttribute("aria-pressed", String(satOn)); applySat(); }
      else if (a === "wx") { const on = b.getAttribute("aria-pressed") !== "true"; b.setAttribute("aria-pressed", String(on)); O.wxOn = on; wxKey = ""; refresh(true); if (!on) clearWind(); }
      else if (a === "box" && map) { const c = map.getCenter(); if (O.onBox) O.onBox(c.lat, c.lng); }
    });
    return ui;
  }

  // ---------------------------------------------------------------- style: OpenFreeMap Liberty + satellite + terrain + sky
  async function style() {
    const st = await (await fetch(STYLE)).json();
    st.projection = { type: "globe" };
    st.sources.cu_terrain = { type: "raster-dem", tiles: [TERRAIN], encoding: "terrarium", tileSize: 256, maxzoom: 15, attribution: ATTR_TERRAIN };
    st.sources.cu_hill = { type: "raster-dem", tiles: [TERRAIN], encoding: "terrarium", tileSize: 256, maxzoom: 15 };
    st.sources.cu_s2 = { type: "raster", tiles: [S2], tileSize: 256, maxzoom: 14, attribution: ATTR_S2 };
    const at = Math.max(1, st.layers.findIndex((l) => l.type !== "background"));
    st.layers.splice(at, 0, { id: "cu-s2", type: "raster", source: "cu_s2", paint: { "raster-fade-duration": 150 } },
                            { id: "cu-hill", type: "hillshade", source: "cu_hill", paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": "#2a2a2a" } });
    st.terrain = { source: "cu_terrain", exaggeration: 1.3 };
    st.sky = { "sky-color": "#5f9ee6", "horizon-color": "#d9e7f4", "fog-color": "#e8eff6", "sky-horizon-blend": 0.55, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.6,
               "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 8, 0] };
    return st;
  }
  // with the satellite image, the map's own land and water fills are hidden so the image shows; roads, buildings and names stay
  const FILL_HIDE = (l) => l.type === "fill" && !/building/.test(l.id);
  function applySat() {
    if (!map || !map.getStyle()) return;
    map.setLayoutProperty("cu-s2", "visibility", satOn ? "visible" : "none");
    for (const l of map.getStyle().layers) if (FILL_HIDE(l)) map.setLayoutProperty(l.id, "visibility", satOn ? "none" : "visible");
  }

  // ---------------------------------------------------------------- weather on top: the live map's colour layer
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  const imerc = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180 / Math.PI;
  function firstSymbol() { const l = (map.getStyle().layers || []).find((x) => x.type === "symbol"); return l ? l.id : undefined; }
  function colourLayer() {
    const wx = O.wx, name = wx.get("scalar");
    const hide = () => { if (map.getLayer("cu-wx")) map.setLayoutProperty("cu-wx", "visibility", "none"); painted = null; };
    if (!O.wxOn || !name || name === "none") return hide();
    const a = wx.scalarFor(name), R = wx.rampFor(name); if (!a || !R || !R.lut) return hide();
    const b = map.getBounds(), c = map.getCenter(), span = Math.min(160, Math.max(8, (b.getEast() - b.getWest()) * 1.6));
    const n = Math.min(80, Math.max(c.lat + span / 2, -70)), s = Math.max(-80, Math.min(c.lat - span / 2, 70)), w = c.lng - span / 2, e = c.lng + span / 2;
    const W = LITE ? 256 : 400, H = W, cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    const x = cv.getContext("2d"), img = x.createImageData(W, H), D = img.data, y0 = merc(n), y1 = merc(s), rainy = name === "rain";
    for (let r = 0; r < H; r++) { const lat = imerc(y0 + (y1 - y0) * (r + 0.5) / H);
      for (let k = 0; k < W; k++) { const lon = w + (e - w) * (k + 0.5) / W, v = wx.sample(a, lon, lat);
        if (!isFinite(v) || (rainy && v < 0.5) || (R.min != null && v < R.min) || (R.absmin && Math.abs(v) < R.absmin)) continue;
        const t = Math.max(0, Math.min(255, Math.round((R.f(v) - R.lo) / (R.hi - R.lo) * 255))), col = R.lut[t], o = (r * W + k) * 4;
        D[o] = col[0]; D[o + 1] = col[1]; D[o + 2] = col[2]; D[o + 3] = 120; } }
    x.putImageData(img, 0, 0);
    const coords = [[w, n], [e, n], [e, s], [w, s]], url = cv.toDataURL("image/png");
    if (map.getSource("cu-wx")) map.getSource("cu-wx").updateImage({ url, coordinates: coords });
    else { map.addSource("cu-wx", { type: "image", url, coordinates: coords });
      map.addLayer({ id: "cu-wx", type: "raster", source: "cu-wx", paint: { "raster-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0.75, 8, 0.5, 11, 0.25], "raster-fade-duration": 0, "raster-resampling": "linear" } }, firstSymbol()); }
    map.setLayoutProperty("cu-wx", "visibility", "visible");
    painted = { n, s, w, e };
  }

  // ---------------------------------------------------------------- weather on top: moving wind (or current) lines
  const P = { lon: null, lat: null, age: null, life: null, px: null, py: null, n: 0 };
  function clearWind() { const x = ui.cv.getContext("2d"); x.clearRect(0, 0, ui.cv.width, ui.cv.height); }
  function vectors() {                                    // u, v arrays and a speed scale for the live map's moving lines
    const wx = O.wx, flow = wx.get("flow") || "wind", d = wx.data();
    if (wx.get("wind") === false) return null;
    if (flow === "currents") return d.surf && d.surf.cu ? { u: d.surf.cu, v: d.surf.cv, k: 25 } : null;
    if (flow === "waves") return d.surf && d.surf.wu ? { u: d.surf.wu, v: d.surf.wv, k: 12 } : null;
    const l = d.lev && d.lev[wx.get("level")]; return l && l.u ? { u: l.u, v: l.v, k: 1 } : null;
  }
  function spawn(i, b) {
    P.lon[i] = b.getWest() + Math.random() * (b.getEast() - b.getWest()); P.lat[i] = b.getSouth() + Math.random() * (b.getNorth() - b.getSouth());
    P.age[i] = 0; P.life[i] = 40 + Math.random() * 70; P.px[i] = NaN;
  }
  function windFrame() {
    raf = 0; if (!map || !ui || ui.box.hidden) return;
    const V = O.wxOn ? vectors() : null, cv = ui.cv, x = cv.getContext("2d"), dpr = Math.min(window.devicePixelRatio || 1, LITE ? 1.5 : 2);
    const w = ui.mapEl.clientWidth, h = ui.mapEl.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    if (!V) { clearWind(); raf = requestAnimationFrame(windFrame); return; }
    const b = map.getBounds(), n = LITE ? 450 : 1100;
    if (P.n !== n) { P.n = n; for (const k of ["lon", "lat", "age", "life", "px", "py"]) P[k] = new Float32Array(n); for (let i = 0; i < n; i++) { spawn(i, b); P.age[i] = Math.random() * P.life[i]; } }
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (moving) x.clearRect(0, 0, w, h);                  // while the map moves, no trails (they would smear)
    else { x.globalCompositeOperation = "destination-in"; x.fillStyle = "rgba(0,0,0,0.86)"; x.fillRect(0, 0, w, h); x.globalCompositeOperation = "source-over"; }
    const degPx = (b.getEast() - b.getWest()) / Math.max(1, w), step = degPx * 0.45 * V.k, css = (window.WxMap && window.WxMap.FLOW && window.WxMap.FLOW.css) || null;
    x.lineWidth = LITE ? 1.2 : 1.0; x.lineCap = "round"; x.globalAlpha = 0.75;
    for (let i = 0; i < n; i++) {
      const lon = P.lon[i], lat = P.lat[i], u = O.wx.sample(V.u, lon, lat), v = O.wx.sample(V.v, lon, lat);
      if (!isFinite(u) || !isFinite(v) || ++P.age[i] > P.life[i] || lat < b.getSouth() || lat > b.getNorth() || lon < b.getWest() || lon > b.getEast()) { spawn(i, b); continue; }
      const sp = Math.hypot(u, v); P.lon[i] = lon + u * step / Math.max(0.2, Math.cos(lat * Math.PI / 180)); P.lat[i] = lat + v * step;
      const p = map.project([P.lon[i], P.lat[i]]);
      if (isFinite(P.px[i]) && !moving) { x.strokeStyle = css ? css[Math.min(255, Math.round(sp / (V.k === 1 ? 60 : 2) * 255))] : "rgba(255,255,255,.8)";
        x.beginPath(); x.moveTo(P.px[i], P.py[i]); x.lineTo(p.x, p.y); x.stroke(); }
      P.px[i] = p.x; P.py[i] = p.y;
    }
    x.globalAlpha = 1;
    raf = requestAnimationFrame(windFrame);
  }

  // ---------------------------------------------------------------- keep in step with the live map (time, height, layer)
  function refresh(force) {
    if (!map || !O || ui.box.hidden || !loaded) return;            // (isStyleLoaded() stays false while tiles stream in)
    const wx = O.wx, k = `${wx.time()}|${wx.get("level")}|${wx.get("scalar")}|${(wx.meta() || {}).cycle}|${O.wxOn}`;
    const b = map.getBounds(), p = painted;
    const out = !p || b.getNorth() > p.n || b.getSouth() < p.s || b.getWest() < p.w || b.getEast() > p.e || (b.getEast() - b.getWest()) < (p.e - p.w) / 5;
    if (force || k !== wxKey || out) { wxKey = k; try { colourLayer(); } catch (e) { console.warn("close-up colour layer:", e); } }
  }
  let poll = 0;

  // ---------------------------------------------------------------- open and close
  async function open(o) {
    O = Object.assign({ wxOn: true }, o); closing = false;
    const u = shell(o.host); u.box.hidden = false; u.box.classList.add("cu-entering"); u.msg.textContent = T("cu.loading", "Opening the close-up map…");
    try {
      await loadLib();
      if (typeof window.maplibregl.supported === "function" && !window.maplibregl.supported()) throw new Error("webgl");
      if (!map) {
        map = new window.maplibregl.Map({ container: u.mapEl, style: await style(), center: [o.lon, o.lat], zoom: 4.2, pitch: 0, maxPitch: 78,
          attributionControl: false, pixelRatio: Math.min(window.devicePixelRatio || 1, LITE ? 1.5 : 2), fadeDuration: 150, renderWorldCopies: false });
        map.addControl(new window.maplibregl.NavigationControl({ visualizePitch: true, showCompass: true }), "top-right");
        map.addControl(new window.maplibregl.AttributionControl({ compact: true, customAttribution: "Weather: NOAA GFS" }), "bottom-left");
        const backdrop = () => { const t = Math.max(0, Math.min(1, (map.getZoom() - 4.8) / 2)); u.box.style.setProperty("--cu-sky", t.toFixed(2)); };
        map.on("zoom", backdrop); backdrop();                // space when far out, a daytime sky behind the horizon when close
        map.on("movestart", () => { moving = true; });
        map.on("moveend", () => { moving = false; refresh(); });
        const leave = (e) => { if (!closing && !entering && map.getZoom() < EXIT_ZOOM && (e.originalEvent || e.type === "zoomend")) close(true); };
        map.on("zoom", leave); map.on("zoomend", leave);
        map.on("click", (e) => pick(e.lngLat));
        await new Promise((ok) => map.once("load", ok)); loaded = true;
        if (LITE) { const at = u.box.querySelector(".maplibregl-ctrl-attrib"); if (at) at.classList.remove("maplibregl-compact-show"); }   // phones: credits behind the (i)
        applySat();
      } else { map.jumpTo({ center: [o.lon, o.lat], zoom: 4.2, pitch: 0, bearing: 0 }); map.resize(); }
      u.box.classList.remove("cu-entering"); u.msg.textContent = "";
      entering = true; map.once("moveend", () => { entering = false; });
      map.easeTo({ zoom: LITE ? 6.2 : 6.6, pitch: 55, duration: 1800, essential: true });
      wxKey = ""; refresh(true); clearInterval(poll); poll = setInterval(() => refresh(), 600);
      if (!raf) raf = requestAnimationFrame(windFrame);
      return true;
    } catch (e) {
      console.warn("close-up map:", e); u.msg.textContent = T("cu.fail", "The close-up map could not start here. Returning to the globe…");
      setTimeout(() => close(true), 2200); return false;
    }
  }
  function close(toGlobe) {
    if (!ui || ui.box.hidden) return; closing = true;
    clearInterval(poll); if (raf) cancelAnimationFrame(raf); raf = 0; clearWind();
    const c = map ? map.getCenter() : null; ui.box.hidden = true;
    if (O && O.onClose) O.onClose({ lat: c ? c.lat : O.lat, lon: c ? c.lng : O.lon, toGlobe: !!toGlobe });
  }

  // ---------------------------------------------------------------- tap: height, nearest place, and the live map's readout
  async function pick(ll) {
    const e = map.queryTerrainElevation ? map.queryTerrainElevation(ll) : null, ex = map.getTerrain ? (map.getTerrain() || {}).exaggeration || 1 : 1;
    const h = e != null && isFinite(e) ? Math.round(e / ex) : null;
    let place = null;
    try { if (window.WxMap && window.WxMap.places) { const P_ = await window.WxMap.places(true); let best = null, bd = 1e9;
      for (const p of P_ || []) { const dk = 111.2 * Math.hypot(p[1] - ll.lat, (p[2] - ll.lng) * Math.cos(ll.lat * Math.PI / 180)); if (dk < bd) { bd = dk; best = p; } }
      if (best && bd < 150) place = bd < 8 ? T("d3.at", "at {p}", { p: window.WxMap.placeName(best) }) : T("cu.near", "{d} km from {p}", { d: Math.round(bd / 5) * 5, p: window.WxMap.placeName(best) }); } } catch (err) { /* ignore */ }
    const lines = [`${Math.abs(ll.lat).toFixed(3)}° ${ll.lat >= 0 ? "N" : "S"}, ${Math.abs(ll.lng).toFixed(3)}° ${ll.lng >= 0 ? "E" : "W"}`];
    if (h != null) lines.push(h >= 0 ? T("cu.elev", "{h} m above sea level", { h: h.toLocaleString() }) : T("cu.depth", "Sea"));
    if (place) lines.push(place);
    new window.maplibregl.Popup({ closeButton: true, maxWidth: "260px", className: "cu-pop" }).setLngLat(ll).setHTML(lines.map((x, i) => (i ? `<p>${x}</p>` : `<p><b>${x}</b></p>`)).join("")).addTo(map);
    if (O.onPick) try { O.onPick(O.wx.readout(ll.lng, ll.lat)); } catch (err) { /* ignore */ }
  }

  window.CloseUp = { open, close, get open_() { return !!(ui && !ui.box.hidden); }, get map() { return map; } };
})();
