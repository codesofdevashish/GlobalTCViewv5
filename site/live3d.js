/* GlobalTCView: the live map's optional 3D view.
   Loaded only when someone presses "3D clouds and sky here" on the live map; nothing here runs before that.
   It cuts a 30 x 30 degree box around the centre of the map out of the small 3D tiles the live-map pipeline writes
   (data/wx/t<i>_3d_<r>_<c>.bin: u, v, w, rh at 10 heights, then sst and land; see scripts/wxfields.py), works out the
   spin (vorticity) from the winds, packs it in the storm-cube format and shows it in the same viewer as Storm analysis,
   with its own time control. About 160 kB per time; all times load together (about 2.4 MB). */
(function () {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const HI = () => !!(window.I18N && window.I18N.lang === "hi");
  const T = (k, en, v = {}) => { let x = (window.I18N && window.I18N.lang === "hi" && window.I18N.t(k, v, "")) || en; for (const [a, b] of Object.entries(v)) x = x.split(`{${a}}`).join(b); return x; };
  const HALF = 15, VO = [-2e-4, 8e-4];
  const LITE = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);
  // free, keyless tile services (see About): AWS Terrain Tiles (terrarium PNG) and Sentinel-2 cloudless by EOX (non-commercial, attribution)
  const AWS_TERRAIN = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
  const EOX_S2 = (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/${z}/${y}/${x}.jpg`;
  let ui = null, viewer = null, cur = null, play = 0;

  function shell() {
    if (ui) return ui;
    const box = document.createElement("section");
    box.className = "l3d"; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-labelledby", "l3d-h"); box.hidden = true;
    box.innerHTML = `
      <header class="l3d-top"><h2 id="l3d-h"></h2>
        <button type="button" class="l3d-x" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></header>
      <div class="l3d-host s3d-host"></div>
      <div class="l3d-time" role="group">
        <button type="button" class="l3d-play" aria-pressed="false">▶</button>
        <input type="range" class="l3d-t" min="0" max="0" step="any" value="0">
        <output class="l3d-out"></output>
      </div>
      <p class="l3d-msg" aria-live="polite"></p>
      <p class="l3d-attr"></p>`;
    document.body.append(box);
    ui = { box, attr: box.querySelector(".l3d-attr"), host: box.querySelector(".l3d-host"), h: box.querySelector("#l3d-h"), t: box.querySelector(".l3d-t"), out: box.querySelector(".l3d-out"),
           play: box.querySelector(".l3d-play"), msg: box.querySelector(".l3d-msg") };
    box.querySelector(".l3d-x").addEventListener("click", () => close());
    box.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.fullscreenElement && !box.querySelector(".s3d-skymode")) close(); });
    ui.t.addEventListener("input", () => { stop(); setT(+ui.t.value); });
    ui.play.addEventListener("click", () => (play ? stop() : start()));
    ui.play.setAttribute("aria-label", T("d3.play", "Play"));
    return ui;
  }
  function label(ms) {
    if (!cur) return "";
    const d = new Date(ms), i = nearest(ms), tm = cur.times[i], h = Math.round((ms - cur.nowMs) / 36e5);
    const when = `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
    const rel = Math.abs(h) < 6 ? T("d3.now", "Now") : h < 0 ? T("d3.ago", "{n} h ago", { n: -h }) : T("d3.ahead", "+{n} h", { n: h });
    return `${rel} · ${when}${tm && tm.kind === "forecast" ? ` · ${T("d3.fc", "forecast")}` : ""}`;
  }
  const nearest = (ms) => cur.ms.reduce((b, x, i) => (Math.abs(x - ms) < Math.abs(cur.ms[b] - ms) ? i : b), 0);
  function setT(ms) { if (!viewer || !cur) return; cur.at = ms; viewer.setTime(ms); ui.t.value = ms; ui.out.textContent = label(ms); }
  function start() {
    if (!cur) return; let last = 0; ui.play.textContent = "❚❚"; ui.play.setAttribute("aria-pressed", "true");
    if (cur.at >= cur.ms[cur.ms.length - 1]) cur.at = cur.ms[0];
    const step = (now) => { if (!play) return; const dt = last ? Math.min(0.1, (now - last) / 1000) : 0; last = now;
      let t = cur.at + dt * 10 * 36e5; if (t > cur.ms[cur.ms.length - 1]) t = cur.ms[0];        // 10 hours of weather a second
      setT(t); play = requestAnimationFrame(step); };
    play = requestAnimationFrame(step);
  }
  function stop() { if (play) cancelAnimationFrame(play); play = 0; if (ui) { ui.play.textContent = "▶"; ui.play.setAttribute("aria-pressed", "false"); } }

  // ---------------------------------------------------------------- building the box from the tiles
  async function fetchTile(url) { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`); return new Uint8Array(await r.arrayBuffer()); }
  async function build(meta, base, clat, clon, onProgress) {
    const d3 = meta.d3, n = d3.n, nz = d3.levels.length, TL = d3.tile, nv = d3.vars.length, N = 2 * HALF + 1;
    const lon360 = (x) => ((x % 360) + 360) % 360;
    const where = (lat, lon) => { const r = Math.min(d3.rows - 1, Math.max(0, Math.floor((90 - lat) / TL))), ln = lon360(lon), c = Math.floor(ln / TL) % d3.cols;
      return [r, c, lat - (90 - TL * r - TL), Math.round(ln - TL * c)]; };                   // tile row, column, row from the south edge, column from the west edge
    const need = new Set();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const [r, c] = where(clat - HALF + y, clon - HALF + x); need.add(`${r}_${c}`); }
    const idx = d3.times.filter((i) => meta.times[i]), keys = [...need]; let done = 0; const total = idx.length * keys.length;
    const tiles = await Promise.all(idx.map((i) => Promise.all(keys.map((k) => fetchTile(`${base}t${i}_3d_${k}.bin`).then((b) => { onProgress(++done, total); return [k, b]; })))));
    const per = (nv + 1) * nz * N * N + d3.sfc.length * N * N, out = new Uint8Array(per * idx.length);
    const dec = (b, lo, hi) => (b === 255 ? NaN : lo + (b / 254) * (hi - lo));
    const hemi = clat >= 0 ? 1 : -1, dy = 111.2e3;
    idx.forEach((ti, s) => {
      const tl = Object.fromEntries(tiles[s]), o = out.subarray(s * per, (s + 1) * per);
      const at = (lat, lon) => { const [r, c, ty, tx] = where(lat, lon); return [tl[`${r}_${c}`], ty * n + tx]; };
      const U = new Float32Array(nz * N * N), V = new Float32Array(nz * N * N);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const [b, j] = at(clat - HALF + y, clon - HALF + x), p = y * N + x;
        for (let v = 0; v < nv; v++) for (let k = 0; k < nz; k++) o[v * nz * N * N + k * N * N + p] = b[(v * nz + k) * n * n + j];
        for (let k = 0; k < nz; k++) { U[k * N * N + p] = dec(b[(0 * nz + k) * n * n + j], d3.vars[0].lo, d3.vars[0].hi); V[k * N * N + p] = dec(b[(1 * nz + k) * n * n + j], d3.vars[1].lo, d3.vars[1].hi); }
        d3.sfc.forEach((_, f) => { o[(nv + 1) * nz * N * N + f * N * N + p] = b[nv * nz * n * n + f * n * n + j]; });
      }
      for (let k = 0; k < nz; k++) for (let y = 0; y < N; y++) {                              // relative vorticity, cyclonic positive in both hemispheres
        const dx = dy * Math.max(0.05, Math.cos((clat - HALF + y) * Math.PI / 180));
        for (let x = 0; x < N; x++) {
          const x0 = Math.max(0, x - 1), x1 = Math.min(N - 1, x + 1), y0 = Math.max(0, y - 1), y1 = Math.min(N - 1, y + 1), K = k * N * N;
          const vo = hemi * ((V[K + y * N + x1] - V[K + y * N + x0]) / ((x1 - x0) * dx) - (U[K + y1 * N + x] - U[K + y0 * N + x]) / ((y1 - y0) * dy));
          o[nv * nz * N * N + K + y * N + x] = isFinite(vo) ? Math.round((Math.min(VO[1], Math.max(VO[0], vo)) - VO[0]) / (VO[1] - VO[0]) * 254) : 255;
        }
      }
    });
    const hdr = { v: 1, levels: d3.levels, nx: N, ny: N, nz, res: 1, half: HALF, step_h: 12, hemi,
      vars: [...d3.vars, { name: "vo", lo: VO[0], hi: VO[1] }], sfc: d3.sfc,
      times: idx.map((i) => meta.times[i].time), centres: idx.map(() => [clat, clon]), fcst: idx.map((i) => (meta.times[i].kind === "forecast" ? 1 : 0)),
      source: "NOAA GFS 1 degree (live map)" };
    const hb = new TextEncoder().encode(JSON.stringify(hdr)), buf = new Uint8Array(4 + hb.length + out.length);
    new DataView(buf.buffer).setUint32(0, hb.length, true); buf.set(hb, 4); buf.set(out, 4 + hb.length);
    return { buf: buf.buffer, times: idx.map((i) => meta.times[i]) };
  }

  // ---------------------------------------------------------------- web-Mercator tiles read in the browser
  function image(url, ms = 9000) {
    return new Promise((ok, no) => { const im = new Image(); im.crossOrigin = "anonymous"; im.decoding = "async";
      const t = setTimeout(() => { im.src = ""; no(new Error("timeout")); }, ms);
      im.onload = () => { clearTimeout(t); ok(im); }; im.onerror = () => { clearTimeout(t); no(new Error(url)); }; im.src = url; });
  }
  function pixels(im) { const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
    const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0); return x.getImageData(0, 0, c.width, c.height); }
  const mx = (lon, Z) => ((lon + 180) / 360) * Z;
  const my = (lat, Z) => { const r = Math.max(-85, Math.min(85, lat)) * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Z; };
  async function mercator(url, z, clat, clon) {          // all tiles covering the box; returns px(lat, lon) -> [ImageData, x, y] in pixels
    const Z = 2 ** z, x0 = Math.floor(mx(clon - HALF, Z)), x1 = Math.floor(mx(clon + HALF, Z)), y0 = Math.floor(my(clat + HALF, Z)), y1 = Math.floor(my(clat - HALF, Z));
    const jobs = []; for (let y = Math.max(0, y0); y <= Math.min(Z - 1, y1); y++) for (let x = x0; x <= x1; x++) { const xx = ((x % Z) + Z) % Z;
      jobs.push(image(url(z, xx, y)).then((im) => [`${xx}_${y}`, pixels(im)])); }
    const T_ = Object.fromEntries(await Promise.all(jobs));
    return (lat, lon) => { const fx = mx(lon, Z), fy = my(lat, Z), tx = ((Math.floor(fx) % Z) + Z) % Z, ty = Math.max(0, Math.min(Z - 1, Math.floor(fy))), d = T_[`${tx}_${ty}`];
      if (!d) return null; return [d, (fx - Math.floor(fx)) * d.width, (fy - Math.floor(fy)) * d.height]; };
  }
  async function terrainAWS(clat, clon) {                 // AWS Terrain Tiles: elevation = R x 256 + G + B / 256 - 32768 (metres)
    const z = LITE ? 4 : 5, n = LITE ? 121 : 181, d = 2 * HALF / (n - 1), at = await mercator(AWS_TERRAIN, z, clat, clon);
    const elevPx = (D, x, y) => { x = Math.max(0, Math.min(D.width - 1, x)); y = Math.max(0, Math.min(D.height - 1, y)); const o = (y * D.width + x) * 4, p = D.data;
      return p[o] * 256 + p[o + 1] + p[o + 2] / 256 - 32768; };
    const elev = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const r = at(clat - HALF + j * d, clon - HALF + i * d); if (!r) throw new Error("missing tile");
      const [D, x, y] = r, x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5), fx = x - 0.5 - x0, fy = y - 0.5 - y0;
      elev[j * n + i] = (elevPx(D, x0, y0) * (1 - fx) + elevPx(D, x0 + 1, y0) * fx) * (1 - fy) + (elevPx(D, x0, y0 + 1) * (1 - fx) + elevPx(D, x0 + 1, y0 + 1) * fx) * fy;
    }
    return { n, elev, src: "aws" };
  }
  async function satellite(clat, clon) {                  // Sentinel-2 cloudless: sampler (u, v) -> [r, g, b] in 0..1
    const at = await mercator(EOX_S2, LITE ? 4 : 5, clat, clon);
    return (u, v) => { const r = at(clat - HALF + v * 2 * HALF, clon - HALF + u * 2 * HALF); if (!r) return [0.1, 0.2, 0.3];
      const [D, x, y] = r, o = (Math.min(D.height - 1, y | 0) * D.width + Math.min(D.width - 1, x | 0)) * 4; return [D.data[o] / 255, D.data[o + 1] / 255, D.data[o + 2] / 255]; };
  }
  async function placesIn(clat, clon) {                   // towns in the box, most important first
    if (!window.WxMap || !window.WxMap.places) return [];
    const P = await window.WxMap.places(), out = [];
    for (const p of P || []) { if (Math.abs(p[1] - clat) > HALF || Math.abs(((p[2] - clon + 540) % 360) - 180) > HALF) continue;
      out.push({ name: window.WxMap.placeName ? window.WxMap.placeName(p) : p[0], lat: p[1], lon: clon + (((p[2] - clon + 540) % 360) - 180), pop: p[4] || 0 });
      if (out.length >= (LITE ? 30 : 60)) break; }
    return out;
  }

  // ---------------------------------------------------------------- terrain (AWS tiles first, then the site's own ETOPO1 tiles) and place names
  async function terrain(clat, clon) {
    try { return await terrainAWS(clat, clon); } catch (e) { console.warn("3D view: AWS terrain unavailable, using the site's own tiles", e); }
    try {
      const m = await (await fetch("data/terrain/meta.json")).json(), d = m.d, n = Math.round(2 * HALF / d) + 1, tl = m.tile, tn = m.n;
      const where = (lat, lon) => { const r = Math.min(m.rows - 1, Math.max(0, Math.floor((90 - lat) / tl))), ln = ((lon % 360) + 360) % 360, c = Math.floor(ln / tl) % m.cols;
        return [`${r}_${c}`, Math.round((lat - (90 - tl * r - tl)) / d), Math.min(tn - 1, Math.round((ln - tl * c) / d))]; };
      const keys = new Set(); for (let y = 0; y < n; y += 8) for (let x = 0; x < n; x += 8) keys.add(where(clat - HALF + y * d, clon - HALF + x * d)[0]);
      for (const [la, lo] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) keys.add(where(clat + la * HALF, clon + lo * HALF)[0]);
      const tiles = Object.fromEntries(await Promise.all([...keys].map(async (k) => { const r = await fetch(`data/terrain/e_${k}.bin`); if (!r.ok) throw new Error(k); return [k, new Int16Array(await r.arrayBuffer())]; })));
      const elev = new Float32Array(n * n);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const [k, ty, tx] = where(clat - HALF + y * d, clon - HALF + x * d); elev[y * n + x] = tiles[k][ty * tn + tx]; }
      return { n, elev, src: "etopo" };
    } catch (e) { return null; }                          // no terrain at all: the floor stays flat
  }
  async function placeAt(lat, lon) {                     // the nearest named place, "35 km NE of Shillong"
    if (!window.WxMap || !window.WxMap.places) return null;
    const P = await window.WxMap.places(); if (!P || !P.length) return null;
    const R = Math.PI / 180; let best = null, bd = 1e9;
    for (const p of P) { const dl = (p[1] - lat) * R, dn = (p[2] - lon) * R, a = Math.sin(dl / 2) ** 2 + Math.cos(lat * R) * Math.cos(p[1] * R) * Math.sin(dn / 2) ** 2, dk = 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
      const score = dk - Math.log10(Math.max(10, p[4] || 10)) * 4; if (dk < 160 && score < bd) { bd = score; best = [p, dk]; } }
    if (!best) return null;
    const [p, dk] = best, name = window.WxMap.placeName ? window.WxMap.placeName(p) : p[0];
    if (dk < 8) return T("d3.at", "at {p}", { p: name });
    const br = Math.atan2(Math.sin((lon - p[2]) * R) * Math.cos(lat * R), Math.cos(p[1] * R) * Math.sin(lat * R) - Math.sin(p[1] * R) * Math.cos(lat * R) * Math.cos((lon - p[2]) * R)) / R;
    const dir = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((br + 360) % 360) / 45) % 8];
    return T("d3.near", "{d} km {dir} of {p}", { d: Math.round(dk / 5) * 5, dir, p: name });
  }

  // ---------------------------------------------------------------- open and close
  async function open({ lat, lon, ms, meta, base = "data/wx/", onClose, sky = false, entry = false }) {
    const u = shell(); stop(); u.box.hidden = false; u.box._onClose = onClose;
    u.box.classList.toggle("l3d-entering", entry);           // from the globe: stay invisible until the box is ready, then fade in
    if (!meta || !meta.d3 || !meta.d3.times || !meta.d3.times.length) { u.msg.textContent = T("d3.none", "The 3D data are not ready yet. They arrive with the next live-map update."); return; }
    const clat = Math.max(-74, Math.min(74, Math.round(lat))), clon = Math.round(((lon + 540) % 360) - 180);
    const ns = clat >= 0 ? T("d3.n", "N") : T("d3.s", "S"), ew = clon >= 0 ? T("d3.e", "E") : T("d3.w", "W");
    u.h.textContent = T("d3.title", "3D atmosphere around {p}", { p: `${Math.abs(clat)}° ${ns}, ${Math.abs(clon)}° ${ew}` });
    if (!viewer) {
      viewer = window.Storm3D && window.Storm3D.create(u.host, { title: T("d3.vtitle", "3D atmosphere"), life: T("d3.life", "Record all times, start to end"), noVideo: true,
        note: T("d3.vnote", "NOAA GFS 1° fields, a 30° box around the centre of the map, every 12 hours, blended in between. Heights are pressure levels, stretched upward for clarity. Zoom all the way in, or press Sky, to stand on the surface and look up."),
        onTime: (t) => { if (ui) { ui.t.value = t; ui.out.textContent = label(t); } },
        placeAt, onZoomOut: () => { if (ui && ui.box._entry) close(true); } });
      if (!viewer) { u.msg.textContent = T("d3.nogl", "Your browser could not start 3D graphics."); return; }
    }
    u.msg.textContent = T("d3.loading", "Loading the 3D data…"); u.box._entry = entry;
    try {
      const terr = terrain(clat, clon), sat = satellite(clat, clon).catch(() => null), towns = placesIn(clat, clon).catch(() => []);
      const b = await build(meta, base, clat, clon, (k, n) => { u.msg.textContent = T("d3.loadingn", "Loading the 3D data… {k} of {n}", { k, n }); });
      cur = { times: b.times, ms: b.times.map((x) => Date.parse(x.time.replace("Z", ":00Z"))), at: 0 };
      cur.nowMs = cur.ms[Math.max(0, b.times.findIndex((x) => x.offset_h === 0))];
      viewer.setActive(true);
      const ok = await viewer.load(`live:${clat}:${clon}:${meta.cycle}`, b.buf);
      if (!ok) throw new Error("load");
      u.t.min = cur.ms[0]; u.t.max = cur.ms[cur.ms.length - 1];
      setT(isFinite(ms) ? Math.min(Math.max(ms, cur.ms[0]), cur.ms[cur.ms.length - 1]) : cur.nowMs);
      const tr = await terr, sm = await sat;
      if (tr) tr.sat = sm; viewer.setTerrain(tr); viewer.setPlaces(await towns);
      const cred = [tr ? (tr.src === "aws" ? 'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">AWS Terrain Tiles</a>' : "Terrain: NOAA ETOPO1") : "",
        tr && sm ? 'Imagery: <a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless - https://s2maps.eu</a> by <a href="https://eox.at" target="_blank" rel="noopener">EOX IT Services GmbH</a> (contains modified Copernicus Sentinel data 2024)' : "",
        "Weather: NOAA GFS", "Places: Natural Earth"].filter(Boolean);
      u.attr.innerHTML = cred.join(" · ");
      placeAt(clat, clon).then((t) => { if (t) u.h.textContent = T("d3.title2", "3D atmosphere around {p}, {q}", { p: `${Math.abs(clat)}° ${ns}, ${Math.abs(clon)}° ${ew}`, q: t }); });
      u.msg.textContent = ""; u.box.classList.remove("l3d-entering");
      if (entry) viewer.intro(); if (sky) viewer.sky(true, 0, 0, 0);
      u.box.querySelector(".s3d-cv").focus({ preventScroll: true });
    } catch (e) {
      u.msg.textContent = T("d3.fail", "The 3D data could not be loaded. Try again after the next live-map update."); console.warn("3D view:", e);
      if (entry) { u.box.classList.remove("l3d-entering"); setTimeout(() => close(true), 2500); }
    }
  }
  function close(viaZoom) {
    if (!ui || ui.box.hidden) return; stop(); if (viewer) { viewer.sky(false); viewer.setActive(false); }
    if (document.fullscreenElement) try { document.exitFullscreen(); } catch (e) { /* ignore */ }
    ui.box.hidden = true; if (ui.box._onClose) ui.box._onClose({ ms: cur ? cur.at : NaN, viaZoom: viaZoom === true });
  }
  window.Live3D = { open, close, get open_() { return !!(ui && !ui.box.hidden); } };
})();
