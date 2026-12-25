/* Interactive 3D structure of a tropical cyclone (Storm analysis -> 3D flows).
   Data: a storm-following box of GFS fields from 1000 to 200 hPa (tc3d/cube.py): winds, vertical motion,
   relative humidity and vorticity, every 6 hours, blended smoothly in between.
   Drawn with three.js:
     - surfaces by raymarching a 3D texture (WebGL2): the vortex column (vorticity), rising air (omega) and the moist
       canopy (relative humidity), shaded and coloured by height;
     - wind particles carried by the 3D winds, coloured by speed;
     - horizontal streamlines on a chosen level;
     - a floor coloured by wind speed at the lowest shown level, with contours and the coast.
   Orbit (drag), zoom (wheel or pinch), pan (right-drag, shift-drag or two fingers); height range adjustable. */
(function () {
  "use strict";
  const T = window.THREE;
  const LITE = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);
  const H = 1.15;                                   // world height of the 1000-200 hPa column (vertical exaggeration)
  const JET = [[0, [0.10, 0.20, 0.85]], [0.2, [0.05, 0.60, 0.95]], [0.4, [0.25, 0.85, 0.65]], [0.55, [0.75, 0.90, 0.25]],
               [0.7, [0.98, 0.80, 0.15]], [0.85, [0.98, 0.45, 0.10]], [1, [0.85, 0.10, 0.08]]];
  const jet = (x) => { x = Math.max(0, Math.min(1, x)); for (let i = 1; i < JET.length; i++) if (x <= JET[i][0]) {
    const [a, ca] = JET[i - 1], [b, cb] = JET[i], f = (x - a) / (b - a); return ca.map((c, k) => c + (cb[k] - c) * f); } return JET[JET.length - 1][1]; };

  // ------------------------------------------------------------------ data
  function parse(buf) {
    const dv = new DataView(buf), n = dv.getUint32(0, true);
    const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
    const { nx, ny, nz } = hdr, n3 = nx * ny * nz, n2 = nx * ny, per = hdr.vars.length * n3 + hdr.sfc.length * n2;
    hdr.raw = new Uint8Array(buf, 4 + n); hdr.per = per; hdr.n3 = n3; hdr.n2 = n2;
    hdr.t = hdr.times.map((s) => Date.parse(s.replace("Z", ":00Z")));
    hdr.lnTop = Math.log(hdr.levels[0] / hdr.levels[hdr.levels.length - 1]);
    hdr.idx = Object.fromEntries(hdr.vars.map((v, i) => [v.name, i]));
    hdr.hasCW = false;                                   // clouds are drawn from humidity (the 24 Dec look); any cloud water in the file is ignored
    hdr.cwHi = hdr.idx.cw != null ? hdr.vars[hdr.idx.cw].hi : 3e-3;
    return hdr;
  }
  function decode(hdr, s) {                          // floats for one time step (particles, floor, streamlines)
    if (!hdr.cache) hdr.cache = new Map();
    if (hdr.cache.has(s)) return hdr.cache.get(s);
    const o = {}, base = s * hdr.per, dq = (b, lo, hi) => (b === 255 ? NaN : lo + (b / 254) * (hi - lo));
    hdr.vars.forEach((v, i) => { const a = new Float32Array(hdr.n3), off = base + i * hdr.n3;
      for (let j = 0; j < hdr.n3; j++) a[j] = dq(hdr.raw[off + j], v.lo, v.hi); o[v.name] = a; });
    hdr.sfc.forEach((v, i) => { const a = new Float32Array(hdr.n2), off = base + hdr.vars.length * hdr.n3 + i * hdr.n2;
      for (let j = 0; j < hdr.n2; j++) a[j] = dq(hdr.raw[off + j], v.lo, v.hi); o[v.name] = a; });
    let vmax = 0; const ku = Math.min(hdr.nz - 1, 6);   // strongest low-level vorticity (for the column threshold)
    for (let k = 0; k <= ku; k++) for (let j = 0; j < hdr.n2; j++) { const x = o.vo[k * hdr.n2 + j]; if (x > vmax) vmax = x; }
    o.vomax = vmax;
    if (hdr.cache.size > 6) hdr.cache.delete(hdr.cache.keys().next().value);
    hdr.cache.set(s, o); return o;
  }
  function texture(hdr, s) {                         // RGBA 3D texture: vorticity, omega, RH bytes, data flag
    if (!hdr.tex) hdr.tex = new Map();
    if (hdr.tex.has(s)) return hdr.tex.get(s);
    const n3 = hdr.n3, base = s * hdr.per, r = hdr.raw, a = new Uint8Array(n3 * 4);
    const ov = base + hdr.idx.vo * n3, ow = base + hdr.idx.w * n3, orh = base + hdr.idx.rh * n3;
    for (let j = 0; j < n3; j++) { const v = r[ov + j], w = r[ow + j], h = r[orh + j];
      a[j * 4] = v; a[j * 4 + 1] = w; a[j * 4 + 2] = h; a[j * 4 + 3] = v === 255 || w === 255 ? 0 : 255; }
    const t = new T.Data3DTexture(a, hdr.nx, hdr.ny, hdr.nz);
    t.format = T.RGBAFormat; t.type = T.UnsignedByteType; t.minFilter = t.magFilter = T.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = T.ClampToEdgeWrapping; t.unpackAlignment = 1; t.needsUpdate = true;
    if (hdr.tex.size > 4) { const k = hdr.tex.keys().next().value; hdr.tex.get(k).dispose(); hdr.tex.delete(k); }
    hdr.tex.set(s, t); return t;
  }

  // ------------------------------------------------------------------ volume shader
  const VERT = `out vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
  const FRAG = `precision highp float; precision highp sampler3D;
  uniform sampler3D tA, tB; uniform float mixT, H, lnTop, pBot, pSpan, steps, mode, time; uniform vec3 bmin, bmax; uniform vec2 half_;
  uniform vec3 thr, on; uniform vec4 rng; uniform vec3 lightDir;
  uniform float ys, skyFade, bright; uniform vec3 sunCol, skyCol, haze;   // sky view only: 1, 0, 1 and the usual colours otherwise
  uniform sampler2D terr; uniform float hasTerr;                            // live-map box only: ground height (y / H), 0 = flat
  float terrY(vec3 p) { return texture(terr, vec2(p.x / (2.0 * half_.x) + 0.5, -p.z / (2.0 * half_.y) + 0.5)).r * H; }
  in vec3 vW; out vec4 fragColor;
  vec3 tc(vec3 p) { float pr = pBot * exp(-p.y / H * lnTop); return vec3(p.x / (2.0 * half_.x) + 0.5, -p.z / (2.0 * half_.y) + 0.5, (pBot - pr) / pSpan); }
  vec4 smp(vec3 p) { vec3 c = tc(p); return mix(texture(tA, c), texture(tB, c), mixT); }
  vec3 fld(vec4 s) { float k = 255.0 / 254.0;
    return vec3((rng.x + s.r * k * (rng.y - rng.x)) * 1e5, -(rng.z + s.g * k * (rng.w - rng.z)), s.b * k * 100.0); }
  float ch(vec3 p, int i) { vec4 s = smp(p); if (s.a < 0.5) return -1e4; vec3 f = fld(s) - thr; return i == 0 ? f.x : (i == 1 ? f.y : f.z); }
  // each feature has its own colour, lighter higher up (the hPa axis gives the heights); the rainbow is kept for wind speed
  vec3 vortexC(float h) { return mix(vec3(0.42, 0.14, 0.62), vec3(0.93, 0.62, 1.00), h); }    // violet
  vec3 moistC(float h) { return mix(vec3(0.55, 0.63, 0.74), vec3(0.97, 0.98, 1.00), h); }     // cloud grey to white
  vec3 jet(float x) { x = clamp(x, 0.0, 1.0);
    vec3 c = mix(vec3(0.10, 0.20, 0.85), vec3(0.05, 0.60, 0.95), smoothstep(0.0, 0.2, x));
    c = mix(c, vec3(0.25, 0.85, 0.65), smoothstep(0.2, 0.4, x)); c = mix(c, vec3(0.75, 0.90, 0.25), smoothstep(0.4, 0.55, x));
    c = mix(c, vec3(0.98, 0.80, 0.15), smoothstep(0.55, 0.7, x)); c = mix(c, vec3(0.98, 0.45, 0.10), smoothstep(0.7, 0.85, x));
    return mix(c, vec3(0.85, 0.10, 0.08), smoothstep(0.85, 1.0, x)); }
  // ---- cloud texture: a few octaves of value noise, drifting slowly
  float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float vn(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
  float fbm(vec3 p) { return 0.55 * vn(p) + 0.28 * vn(p * 2.03 + 7.1) + 0.17 * vn(p * 4.1 + 3.7); }
  // cloud density: humid air above the threshold, thickened where air rises, broken up by the texture
  float dens(vec3 p) {
    vec4 s = smp(p); if (s.a < 0.5) return 0.0;
    vec3 f = fld(s);
    float d = smoothstep(thr.z - 12.0, thr.z + 9.0, f.z) * (0.6 + 0.4 * smoothstep(0.0, 2.5, f.y));
    if (d <= 0.0) return 0.0;
    float n = fbm(p * vec3(9.0, 14.0, 9.0) + vec3(time * 0.03, 0.0, time * 0.02));
    if (skyFade > 0.0) n += 0.22 * (vn(p * vec3(38.0, 60.0, 38.0) + vec3(time * 0.05, 0.0, 0.0)) - 0.5);   // sky view: finer texture seen from below
    d *= smoothstep(0.25, 0.75, n + 0.35 * d);
    float base = smoothstep(0.03, 0.10, p.y);                // cloud base a little above the sea
    return d * base;
  }
  void main() {
    vec3 sc = vec3(1.0, 1.0 / ys, 1.0);                       // the sky view flattens the scene: march in unflattened box space
    vec3 ro = cameraPosition * sc, rd = normalize(vW * sc - ro), inv = 1.0 / rd;
    vec3 t0 = (bmin - ro) * inv, t1 = (bmax - ro) * inv, tl = min(t0, t1), th = max(t0, t1);
    float tn = max(max(max(tl.x, tl.y), tl.z), 0.0), tf = min(min(th.x, th.y), th.z);
    if (tf <= tn) discard;
    float dt = (tf - tn) / steps; vec4 acc = vec4(0.0); vec3 prev = vec3(0.0);
    float jit = h3(vec3(gl_FragCoord.xy, time)) * dt;          // dithering hides banding between steps
    for (int i = 0; i < 400; i++) {
      if (float(i) >= steps || acc.a > 0.98) break;
      float t = tn + jit + float(i) * dt; vec3 p = ro + rd * t;
      if (hasTerr > 0.5 && p.y < terrY(p)) break;               // the ray has reached the ground
      if (mode < 0.5) {                                        // ---- clouds
        float far = skyFade * smoothstep(0.30, 0.92, length((p - ro).xz));   // sky view: clouds melt into the haze towards the horizon
        float d = dens(p) * on.z * (1.0 - far);
        if (d > 0.002) {
          float sh = 0.0;                                      // light reaching this point through the cloud above it
          for (int j = 1; j <= 4; j++) sh += dens(p + lightDir * 0.06 * float(j));
          float lt = exp(-sh * 2.6);
          float hy = clamp(p.y / H, 0.0, 1.0);
          vec3 sun = sunCol, sky = skyCol;
          vec3 col = mix(sky * (0.45 + 0.25 * hy), sun, lt) * (0.55 + 0.45 * hy);   // darker, bluer cloud bases; bright tops
          col = mix(col, haze, far * 0.8);
          float a = 1.0 - exp(-d * dt * 26.0);
          acc.rgb += (1.0 - acc.a) * a * col; acc.a += (1.0 - acc.a) * a;
        }
        if (on.x > 0.5 || on.y > 0.5) {                         // optional see-through shells in cloud mode
          vec4 s = smp(p);
          if (s.a > 0.5) { vec3 f = fld(s) - thr; float g = 0.0; vec3 c = vec3(0.0);
            if (on.x > 0.5 && f.x > 0.0) { g = 0.05; c = vortexC(clamp(p.y / H, 0.0, 1.0)); }
            if (on.y > 0.5 && f.y > 0.0) { g = 0.06; c = vec3(1.0, 0.55, 0.25); }
            if (g > 0.0) { acc.rgb += (1.0 - acc.a) * g * c; acc.a += (1.0 - acc.a) * g; } }
        }
        continue;
      }
      vec4 s = smp(p);                                         // ---- structure surfaces
      if (s.a < 0.5) { prev = vec3(0.0); continue; }
      vec3 inside = step(thr, fld(s)) * on;
      for (int k = 0; k < 3; k++) {
        if (inside[k] < 0.5 || prev[k] > 0.5) continue;
        float a0 = t - dt, a1 = t;
        for (int r = 0; r < 4; r++) { float m = 0.5 * (a0 + a1); if (ch(ro + rd * m, k) > 0.0) a1 = m; else a0 = m; }
        vec3 q = ro + rd * a1; float e = 0.025;
        vec3 g = vec3(ch(q + vec3(e, 0, 0), k) - ch(q - vec3(e, 0, 0), k), ch(q + vec3(0, e, 0), k) - ch(q - vec3(0, e, 0), k),
                      ch(q + vec3(0, 0, e), k) - ch(q - vec3(0, 0, e), k));
        vec3 n = length(g) > 1e-6 ? -normalize(g) : -rd;
        if (dot(n, rd) > 0.0) n = -n;
        float hy = clamp(q.y / H, 0.0, 1.0);
        vec3 col = k == 1 ? mix(vec3(1.0, 0.42, 0.24), vec3(1.0, 0.85, 0.30), hy) : (k == 0 ? vortexC(hy) : moistC(hy));
        float alpha = k == 0 ? 1.0 : (k == 1 ? 0.85 : 0.62);
        float dif = max(dot(n, lightDir), 0.0), rim = pow(1.0 - abs(dot(n, rd)), 2.0);
        vec3 sh = col * (0.38 + 0.72 * dif) + 0.18 * rim;
        acc.rgb += (1.0 - acc.a) * alpha * sh; acc.a += (1.0 - acc.a) * alpha;
      }
      prev = inside;
    }
    if (acc.a < 0.01) discard;
    fragColor = vec4(acc.rgb / acc.a * bright, acc.a);
  }`;

  // ------------------------------------------------------------------ sky dome (sky view): colours from the sun's height, a sun disc, stars at night
  const SKY_V = `varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const SKY_F = `uniform vec3 sun; varying vec3 vD;
  float hs(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  void main() {
    vec3 v = normalize(vD); float e = sun.y, day = smoothstep(-0.12, 0.12, e), up = clamp(v.y, 0.0, 1.0);
    vec3 zen = mix(vec3(0.010, 0.018, 0.045), vec3(0.16, 0.38, 0.78), day), hor = mix(vec3(0.03, 0.05, 0.10), vec3(0.66, 0.80, 0.94), day);
    vec3 c = mix(hor, zen, pow(up, 0.55));
    float cs = max(dot(v, sun), 0.0), tw = 1.0 - smoothstep(0.0, 0.32, abs(e));
    c += vec3(1.0, 0.45, 0.15) * tw * pow(1.0 - up, 4.0) * (0.25 + 0.75 * pow(cs, 3.0)) * 0.9;      // dawn and dusk glow
    c += vec3(1.0, 0.9, 0.7) * pow(cs, 12.0) * 0.35 * day;
    c += vec3(1.0, 0.97, 0.88) * smoothstep(0.9993, 0.9997, cs) * step(-0.02, e);                    // the sun
    if (day < 0.6) c += vec3(0.9, 0.95, 1.0) * step(0.9975, hs(floor(v * 260.0))) * (1.0 - day / 0.6) * up;   // stars
    gl_FragColor = vec4(c, 1.0);
  }`;

  // ------------------------------------------------------------------ the viewer
  function create(host, opts = {}) {
    if (!T) return null;
    host.classList.add("s3d");
    host.innerHTML = `
      <canvas class="s3d-cv" tabindex="0" aria-label="Interactive 3D view of the storm. Drag to orbit, scroll or pinch to zoom."></canvas>
      <div class="s3d-hud"><b class="s3d-title">3D structure</b><span class="s3d-time"></span></div>
      <div class="s3d-leg" aria-label="Legend"></div>
      <div class="s3d-bar" role="toolbar" aria-label="3D view">
        <button type="button" data-a="flow" aria-pressed="true" title="Pause or play the wind particles"><span>❚❚</span> Flow</button>
        <button type="button" data-a="spin" aria-pressed="false" title="Revolve the camera around the storm">⟳ <i>Revolve</i></button>
        <button type="button" data-a="reset" title="Back to the starting view">Reset</button>
        <button type="button" data-a="top" title="Look straight down">Top</button>
        <button type="button" data-a="side" title="Look from the side">Side</button>
        <button type="button" data-a="sky" aria-pressed="false" title="Stand on the surface and look at the sky (or zoom all the way in)">☁ <i>Sky</i></button>
      </div>
      <div class="s3d-info" hidden role="status"><button type="button" class="s3d-info-x" aria-label="Close">×</button><div class="s3d-info-b"></div></div>
      <div class="s3d-skyhud" hidden><span class="s3d-skytxt"></span><button type="button" data-a="unsky">Back to 3D</button></div>
      <div class="s3d-tools" role="toolbar" aria-label="View tools">
        <button type="button" data-a="legend" aria-pressed="true" title="Show or hide the legend" aria-label="Legend"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h3M4 12h3M4 18h3M10 6h10M10 12h10M10 18h10"/></svg></button>
        <button type="button" data-a="panel" aria-expanded="false" aria-controls="s3d-panel" title="Layers, heights and thresholds" aria-label="Layers"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 13 9 5 9-5"/></svg></button>
        <button type="button" data-a="rec" aria-haspopup="menu" aria-expanded="false" title="Save as a video" aria-label="Save as a video" class="rec"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/></svg></button>
        <button type="button" data-a="full" aria-pressed="false" title="Full screen" aria-label="Full screen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button>
      </div>
      <div class="s3d-menu" role="menu" hidden>
        <p class="s3d-ph">Save as a video</p>
        <button type="button" role="menuitem" data-r="life">Record the whole storm, start to end</button>
        <button type="button" role="menuitem" data-r="free">Record what I do (press ■ to stop)</button>
        <button type="button" role="menuitem" data-r="watch">Watch the rendered video instead</button>
        <a role="menuitem" class="s3d-dl" download hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg> Download the rendered video (MP4)</a>
        <p class="s3d-note">Recording happens in your browser and saves an MP4 or WebM file, depending on the browser.</p>
      </div>
      <p class="s3d-recbar" hidden><span class="dot"></span> Recording <b class="s3d-rect">0:00</b> <button type="button" data-a="stop">■ Stop and save</button></p>
      <div class="s3d-panel" id="s3d-panel" hidden>
        <p class="s3d-ph">Style</p>
        <div class="s3d-seg" role="radiogroup" aria-label="Style"><label><input type="radio" name="s3d-style" data-k="style" value="clouds" checked> Clouds</label><label><input type="radio" name="s3d-style" data-k="style" value="structure"> Structure</label></div>
        <p class="s3d-ph">Show</p>
        <label><input type="checkbox" data-k="col"> Vortex column <small>spin (vorticity)</small></label>
        <label><input type="checkbox" data-k="up"> Rising air <small>updrafts</small></label>
        <label><input type="checkbox" data-k="cloud" checked> Cloud and outflow canopy <small class="s3d-cloudsrc">humid air, humidity ≥ <output data-o="rh">85</output> %</small></label>
        <label><input type="checkbox" data-k="parts" checked> Wind particles</label>
        <label><input type="checkbox" data-k="stream"> Streamlines at <select data-k="slev" aria-label="Streamline height"></select></label>
        <label><input type="checkbox" data-k="floor" checked> Floor: wind speed at the lowest height</label>
        <div class="s3d-seg s3d-floorseg" role="radiogroup" aria-label="Floor" hidden><label><input type="radio" name="s3d-floor" data-k="floorsat" value="sat" checked> Satellite</label><label><input type="radio" name="s3d-floor" data-k="floorsat" value="ter"> Terrain colours</label></div>
        <label class="s3d-placerow" hidden><input type="checkbox" data-k="places" checked> Towns and cities</label>
        <p class="s3d-ph">Heights</p>
        <div class="s3d-rng"><span>Bottom</span><input type="range" data-k="kb" min="0" value="0" aria-label="Bottom height"><output data-o="kb"></output></div>
        <div class="s3d-rng"><span>Top</span><input type="range" data-k="kt" min="0" value="0" aria-label="Top height"><output data-o="kt"></output></div>
        <p class="s3d-ph">Thresholds</p>
        <div class="s3d-rng"><span>Column</span><input type="range" data-k="vth" min="10" max="80" value="30" aria-label="Vortex column threshold"><output data-o="vth"></output></div>
        <div class="s3d-rng"><span>Rising</span><input type="range" data-k="wth" min="3" max="40" value="12" aria-label="Rising air threshold"><output data-o="wth"></output></div>
        <div class="s3d-rng" data-row="rth"><span>Humidity</span><input type="range" data-k="rth" min="70" max="99" value="85" aria-label="Humidity threshold"><output data-o="rth"></output></div>
        <div class="s3d-rng" data-row="cth" hidden><span>Cloud</span><input type="range" data-k="cth" min="1" max="50" value="5" aria-label="Cloud water and ice threshold"><output data-o="cth"></output></div>
        <p class="s3d-ph">Particles</p>
        <div class="s3d-rng"><span>Speed</span><input type="range" data-k="pspd" min="1" max="20" value="6" aria-label="Particle speed"><output data-o="pspd"></output></div>
        <p class="s3d-note">GFS model fields (0.5° box that follows the storm, every 6 h, blended in between). Heights are pressure levels; the column is stretched upward for clarity. Keys: drag to orbit, arrows to turn, + and − to zoom.</p>
      </div>
      <p class="s3d-msg" hidden></p>`;
    const cv = host.querySelector(".s3d-cv"), q = (s) => host.querySelector(s);
    if (opts.title) q(".s3d-title").textContent = opts.title;                      // the live map's box has its own wording
    if (opts.note) q(".s3d-panel .s3d-note").textContent = opts.note;
    if (opts.life) q('[data-r="life"]').textContent = opts.life;
    if (opts.noVideo) q('[data-r="watch"]').hidden = true;
    let renderer;
    try { renderer = new T.WebGLRenderer({ canvas: cv, antialias: !LITE, alpha: false, powerPreference: LITE ? "default" : "high-performance" }); }
    catch (e) { q(".s3d-msg").hidden = false; q(".s3d-msg").textContent = "Your browser could not start 3D graphics."; return null; }
    const gl2 = renderer.capabilities.isWebGL2;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LITE ? 1.25 : 1.75));
    const scene = new T.Scene();
    { const c = document.createElement("canvas"); c.width = 4; c.height = 256; const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 0, 256);
      g.addColorStop(0, "#02060d"); g.addColorStop(0.55, "#0a1a2e"); g.addColorStop(1, "#14304d"); x.fillStyle = g; x.fillRect(0, 0, 4, 256);
      scene.background = new T.CanvasTexture(c); }
    scene.fog = new T.Fog(0x0a1a2e, 4.2, 11);
    const cam = new T.PerspectiveCamera(38, 1, 0.01, 50);
    const root = new T.Group(); scene.add(root);

    // ---- state
    const S = { hdr: null, s0: 0, s1: 0, mix: 0, ms: NaN, active: false, flow: true, spin: false, kb: 0, kt: 0, slev: 0,
                show: { col: false, up: false, cloud: true, parts: true, stream: false, floor: true }, sky: false, style: "clouds", vth: 0.30, wth: 1.2, rth: 85, cth: 0.05, pspd: 6, push: 0, q: 1, legend: !LITE,
                dirty: true, lastBuild: 0, built: "" };
    const orbit = { az: -0.75, el: 0.3, dist: 3.5, tx: 0, ty: 0.42, tz: 0 };
    const HOME = { ...orbit };

    // ---- objects
    const boxGeo = new T.BoxGeometry(1, 1, 1);
    const volMat = gl2 ? new T.ShaderMaterial({ glslVersion: T.GLSL3, vertexShader: VERT, fragmentShader: FRAG, side: T.BackSide, transparent: true, depthWrite: false,
      uniforms: { tA: { value: null }, tB: { value: null }, mixT: { value: 0 }, H: { value: H }, lnTop: { value: 1 }, pBot: { value: 1000 }, pSpan: { value: 800 },
        steps: { value: LITE ? 96 : 170 }, bmin: { value: new T.Vector3() }, bmax: { value: new T.Vector3() }, half_: { value: new T.Vector2(1, 1) },
        thr: { value: new T.Vector3(30, 1.2, 90) }, on: { value: new T.Vector3(0, 0, 1) }, rng: { value: new T.Vector4() }, mode: { value: 0 }, time: { value: 0 }, hasCW: { value: 0 }, cwHi: { value: 3e-3 }, cth: { value: 0.05 },
        lightDir: { value: new T.Vector3(0.4, 0.8, 0.45).normalize() }, ys: { value: 1 }, skyFade: { value: 0 }, bright: { value: 1 },
        sunCol: { value: new T.Vector3(1.0, 0.97, 0.92) }, skyCol: { value: new T.Vector3(0.50, 0.60, 0.74) }, haze: { value: new T.Vector3(0.6, 0.7, 0.8) },
        terr: { value: null }, hasTerr: { value: 0 } } }) : null;
    const vol = gl2 ? new T.Mesh(boxGeo, volMat) : null; if (vol) { vol.renderOrder = 3; root.add(vol); }
    const floorCv = document.createElement("canvas"); floorCv.width = floorCv.height = LITE ? 256 : 384;
    const floorTex = new T.CanvasTexture(floorCv);
    const floor = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: floorTex, transparent: true, opacity: 0.96, depthWrite: true }));
    floor.rotation.x = -Math.PI / 2; root.add(floor);
    const frame = new T.LineSegments(new T.EdgesGeometry(boxGeo), new T.LineBasicMaterial({ color: 0x6d8aa6, transparent: true, opacity: 0.35 })); root.add(frame);
    const strMat = new T.LineBasicMaterial({ color: 0xffe14d, transparent: true, opacity: 0.45 });
    const stream = new T.LineSegments(new T.BufferGeometry(), strMat); stream.renderOrder = 2; root.add(stream);
    const plane = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0xffe14d, transparent: true, opacity: 0.55 })); root.add(plane);
    const NP = LITE ? 900 : 2000, TRAIL = 14;
    const pPos = new Float32Array(NP * (TRAIL - 1) * 2 * 3), pCol = new Float32Array(NP * (TRAIL - 1) * 2 * 4);
    const pGeo = new T.BufferGeometry(); pGeo.setAttribute("position", new T.BufferAttribute(pPos, 3)); pGeo.setAttribute("color", new T.BufferAttribute(pCol, 4));
    const parts = new T.LineSegments(pGeo, new T.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: T.AdditiveBlending })); parts.renderOrder = 4; parts.frustumCulled = false; root.add(parts);
    const P = { gx: new Float32Array(NP), gy: new Float32Array(NP), gk: new Float32Array(NP), age: new Float32Array(NP), life: new Float32Array(NP),
                hist: new Float32Array(NP * TRAIL * 3), sp: new Float32Array(NP) };
    const labels = new T.Group(); root.add(labels);
    // sky view: a dome coloured by the real sun position, and the ground under your feet
    const skyMat = new T.ShaderMaterial({ side: T.BackSide, depthTest: false, depthWrite: false, fog: false, uniforms: { sun: { value: new T.Vector3(0, 1, 0) } },
      vertexShader: SKY_V, fragmentShader: SKY_F });
    const dome = new T.Mesh(new T.SphereGeometry(20, 48, 24), skyMat); dome.renderOrder = -10; dome.visible = false; dome.frustumCulled = false; scene.add(dome);
    const ground = new T.Mesh(new T.CircleGeometry(6, 72), new T.MeshBasicMaterial({ color: 0x223322 })); ground.rotation.x = -Math.PI / 2; ground.visible = false; scene.add(ground);

    // ---- geometry helpers
    const G = { hx: 1, hz: 1 };
    const pAt = (k) => { const L = S.hdr.levels, i = Math.max(0, Math.min(L.length - 1, Math.floor(k))), f = k - i; return i >= L.length - 1 ? L[L.length - 1] : L[i] + (L[i + 1] - L[i]) * f; };
    const yOf = (p) => H * Math.log(S.hdr.levels[0] / p) / S.hdr.lnTop;
    const kOf = (p) => { const L = S.hdr.levels; for (let i = 0; i < L.length - 1; i++) if (p <= L[i] && p >= L[i + 1]) return i + (L[i] - p) / (L[i] - L[i + 1]); return p > L[0] ? 0 : L.length - 1; };
    const wx = (gx) => (gx / (S.hdr.nx - 1) * 2 - 1) * G.hx, wz = (gy) => -(gy / (S.hdr.ny - 1) * 2 - 1) * G.hz;

    function sprite(text, size = 0.055, color = "#cfe3f5") {
      const c = document.createElement("canvas"), x = c.getContext("2d"); c.width = 512; c.height = 64;
      x.font = "600 34px system-ui, sans-serif"; x.fillStyle = color; x.textBaseline = "middle"; x.fillText(text, 6, 34);
      const tx = new T.CanvasTexture(c);
      const s = new T.Sprite(new T.SpriteMaterial({ map: tx, transparent: true, depthTest: false })); s.scale.set(size * 8, size, 1); s.center.set(0, 0.5); s.renderOrder = 9; return s;
    }
    function buildLabels() {
      labels.children.slice().forEach((c) => { labels.remove(c); if (c.isSprite) c.material.map.dispose(); c.material.dispose(); if (c.geometry && !c.isSprite) c.geometry.dispose(); });
      const ax = G.hx + 0.04, az = G.hz + 0.04;              // the right-front corner: beside the view, not in front of it
      const pts = [], hdr = S.hdr;
      for (const p of hdr.levels) if (p % 100 === 0 || p === hdr.levels[0]) {
        if (kOf(p) < S.kb - 1e-6 || kOf(p) > S.kt + 1e-6) continue;
        const y = yOf(p); pts.push(ax, y, az, ax + 0.05, y, az);
        const s = sprite(`${p} hPa`); s.position.set(ax + 0.07, y, az); s.center.set(0, 0.5); labels.add(s);
      }
      pts.push(ax, yOf(pAt(S.kb)), az, ax, yOf(pAt(S.kt)), az);
      const tick = new T.LineSegments(new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(pts, 3)), new T.LineBasicMaterial({ color: 0xcfe3f5, transparent: true, opacity: 0.7 }));
      labels.add(tick);
      const n = sprite("N", 0.08, "#ffffff"); n.position.set(0, yOf(pAt(S.kb)) + 0.02, -G.hz - 0.1); n.center.set(0.5, 0.5); labels.add(n);
      const km = Math.round(2 * hdr.half * 111.2 / 100) * 100;
      const sc = sprite(`${km.toLocaleString()} km across`, 0.05); sc.position.set(-G.hx, yOf(pAt(S.kb)) + 0.01, G.hz + 0.12); labels.add(sc);
    }
    function layout() {                                // box, floor and frame for the current height range
      const yb = yOf(pAt(S.kb)), yt = yOf(pAt(S.kt));
      frame.scale.set(2 * G.hx, yt - yb, 2 * G.hz); frame.position.set(0, (yb + yt) / 2, 0);
      floor.scale.set(2 * G.hx, 2 * G.hz, 1); floor.position.set(0, yb - 0.002, 0); relief(yb); buildPlaces();
      if (vol) { vol.scale.copy(frame.scale); vol.position.copy(frame.position);
        volMat.uniforms.bmin.value.set(-G.hx, yb, -G.hz); volMat.uniforms.bmax.value.set(G.hx, yt, G.hz); }
      orbit.ty = HOME.ty = (yb + yt) / 2; buildLabels(); S.built = ""; S.dirty = true;
    }

    // ---- sampling the decoded fields (grid units: gx east, gy north, gk level index)
    function tri(a, gx, gy, gk) {
      const h = S.hdr, nx = h.nx, ny = h.ny, nz = h.nz;
      if (gx < 0 || gy < 0 || gk < 0 || gx > nx - 1 || gy > ny - 1 || gk > nz - 1) return NaN;
      const i = Math.min(nx - 2, gx | 0), j = Math.min(ny - 2, gy | 0), k = Math.min(nz - 2, gk | 0), fx = gx - i, fy = gy - j, fk = gk - k;
      const o = (kk, jj, ii) => a[(kk * ny + jj) * nx + ii];
      const c00 = o(k, j, i) * (1 - fx) + o(k, j, i + 1) * fx, c01 = o(k, j + 1, i) * (1 - fx) + o(k, j + 1, i + 1) * fx;
      const c10 = o(k + 1, j, i) * (1 - fx) + o(k + 1, j, i + 1) * fx, c11 = o(k + 1, j + 1, i) * (1 - fx) + o(k + 1, j + 1, i + 1) * fx;
      return (c00 * (1 - fy) + c01 * fy) * (1 - fk) + (c10 * (1 - fy) + c11 * fy) * fk;
    }
    const F = () => [S.A, S.B];
    const W3 = [0, 0, 0];
    function wind(gx, gy, gk) { const a = S.A, b = S.B, m = S.mix;
      const f = (n) => { const x = tri(a[n], gx, gy, gk), y = tri(b[n], gx, gy, gk); return x + (y - x) * m; };
      W3[0] = f("u"); W3[1] = f("v"); W3[2] = f("w"); return W3; }
    function bil(a, gx, gy, k) { const h = S.hdr, i = Math.min(h.nx - 2, gx | 0), j = Math.min(h.ny - 2, gy | 0), fx = gx - i, fy = gy - j, o = (jj, ii) => a[(k * h.ny + jj) * h.nx + ii];
      return (o(j, i) * (1 - fx) + o(j, i + 1) * fx) * (1 - fy) + (o(j + 1, i) * (1 - fx) + o(j + 1, i + 1) * fx) * fy; }

    // ---- floor: wind speed at the lowest shown height, contours every 10 m/s, the coast
    function buildFloor() {
      const h = S.hdr, [a, b] = F(), m = S.mix, k = Math.round(S.kb), nx = h.nx, ny = h.ny;
      const sp = new Float64Array(nx * ny), land = new Float64Array(nx * ny);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const o = (k * ny + j) * nx + i, n = j * nx + i;
        const u = a.u[o] + (b.u[o] - a.u[o]) * m, v = a.v[o] + (b.v[o] - a.v[o]) * m; sp[n] = Math.hypot(u, v);
        land[n] = (a.land[n] + (b.land[n] - a.land[n]) * m) || 0; }
      const W = floorCv.width, x = floorCv.getContext("2d"), img = x.createImageData(W, W), vmax = 60;
      for (let py = 0; py < W; py++) for (let px = 0; px < W; px++) {
        const gx = px / (W - 1) * (nx - 1), gy = (1 - py / (W - 1)) * (ny - 1), i = Math.min(nx - 2, gx | 0), j = Math.min(ny - 2, gy | 0), fx = gx - i, fy = gy - j;
        const g = (A) => (A[j * nx + i] * (1 - fx) + A[j * nx + i + 1] * fx) * (1 - fy) + (A[(j + 1) * nx + i] * (1 - fx) + A[(j + 1) * nx + i + 1] * fx) * fy;
        const s = Math.max(0, g(sp)), l = g(land), o = (py * W + px) * 4, x = Math.min(1, s / vmax), c = jet(x), a = Math.min(1, Math.max(0, (s - 12) / 25));
        let R = 0.03 + 0.04 * x, Gc = 0.10 + 0.10 * x, B = 0.20 + 0.12 * x;          // deep ocean, a little lighter where windy
        if (TER) { const q = (py * W + px) * 3; R = TER.base[q]; Gc = TER.base[q + 1]; B = TER.base[q + 2]; }   // relief colours and hill shading
        R += (c[0] - R) * a * 0.9; Gc += (c[1] - Gc) * a * 0.9; B += (c[2] - B) * a * 0.9;   // gale-force and stronger winds glow
        if (l > 0.5 && !TER) { R = 0.24; Gc = 0.21; B = 0.15; }
        img.data[o] = 255 * R; img.data[o + 1] = 255 * Gc; img.data[o + 2] = 255 * B; img.data[o + 3] = 255;
      }
      x.putImageData(img, 0, 0);
      if (window.d3 && d3.contours) {
        const sx = W / (nx - 1), path = (geo) => { for (const poly of geo.coordinates) for (const ring of poly) { x.beginPath();
          ring.forEach(([gx, gy], n) => { const X = gx * sx, Y = W - gy * sx; n ? x.lineTo(X, Y) : x.moveTo(X, Y); }); x.stroke(); } };
        const flipY = (A) => { const o = new Float64Array(nx * ny); for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) o[j * nx + i] = A[j * nx + i]; return o; };
        x.lineWidth = 1; x.strokeStyle = "rgba(220,235,250,.28)";
        d3.contours().size([nx, ny]).thresholds([10, 20, 30, 40, 50, 60, 70])(flipY(sp)).forEach(path);
        x.lineWidth = 2; x.strokeStyle = "rgba(235,225,200,.9)"; d3.contours().size([nx, ny]).thresholds([0.5])(flipY(land)).forEach(path);
      }
      floorTex.needsUpdate = true;
    }
    // ---- streamlines on one level
    function buildStream() {
      const h = S.hdr, k = S.slev, y = yOf(h.levels[k]) + 0.003, out = [], [a, b] = F(), m = S.mix;
      const uv = (gx, gy) => { if (gx < 0 || gy < 0 || gx > h.nx - 1 || gy > h.ny - 1) return null;
        const u = bil(a.u, gx, gy, k) * (1 - m) + bil(b.u, gx, gy, k) * m, v = bil(a.v, gx, gy, k) * (1 - m) + bil(b.v, gx, gy, k) * m;
        const s = Math.hypot(u, v); return s > 0.3 && isFinite(s) ? [u / s, v / s] : null; };
      const seeds = LITE ? 11 : 15, used = new Uint8Array(h.nx * h.ny);
      for (let sj = 0; sj < seeds; sj++) for (let si = 0; si < seeds; si++) {
        const gx0 = (si + 0.5) / seeds * (h.nx - 1), gy0 = (sj + 0.5) / seeds * (h.ny - 1);
        if (used[Math.round(gy0) * h.nx + Math.round(gx0)]) continue;
        for (const dir of [1, -1]) { let gx = gx0, gy = gy0;
          for (let n = 0; n < 70; n++) { const d = uv(gx, gy); if (!d) break;
            const mx = gx + d[0] * 0.25 * dir, my = gy + d[1] * 0.25 * dir, d2 = uv(mx, my); if (!d2) break;
            const nx2 = gx + d2[0] * 0.5 * dir, ny2 = gy + d2[1] * 0.5 * dir;
            const c = Math.round(ny2) * h.nx + Math.round(nx2); if (n > 3 && used[c] > 1) break; used[c] = Math.min(255, used[c] + 1);
            out.push(wx(gx), y, wz(gy), wx(nx2), y, wz(ny2)); gx = nx2; gy = ny2; } }
      }
      stream.geometry.dispose(); stream.geometry = new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(out, 3));
      const r = [-G.hx, y, -G.hz, G.hx, y, -G.hz, G.hx, y, -G.hz, G.hx, y, G.hz, G.hx, y, G.hz, -G.hx, y, G.hz, -G.hx, y, G.hz, -G.hx, y, -G.hz];
      plane.geometry.dispose(); plane.geometry = new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(r, 3));
    }
    // ---- particles
    const pcol = (sp) => { const x = Math.min(1, sp / 60);            // calm: pale blue; strong: white, then gold and red
      return x < 0.5 ? [0.45 + 0.9 * x, 0.70 + 0.5 * x, 1.0] : x < 0.8 ? [0.9 + 0.3 * (x - 0.5), 0.95 - 0.5 * (x - 0.5), 1 - 2.3 * (x - 0.5)] : [1, 0.8 - 2 * (x - 0.8), 0.3 - (x - 0.8)]; };
    function spawn(i) {
      const h = S.hdr, r = Math.sqrt(Math.random()) * 0.48, th = Math.random() * 6.283;
      P.gx[i] = (0.5 + r * Math.cos(th)) * (h.nx - 1); P.gy[i] = (0.5 + r * Math.sin(th)) * (h.ny - 1);
      const z = Math.random(), span = S.kt - S.kb;          // most air moves in the low-level inflow and the upper outflow
      P.gk[i] = S.kb + span * (z < 0.55 ? Math.random() * 0.3 : z < 0.8 ? 0.7 + Math.random() * 0.3 : 0.3 + Math.random() * 0.4);
      P.age[i] = 0; P.life[i] = 4 + Math.random() * 5;
      const X = wx(P.gx[i]), Y = yOf(pAt(P.gk[i])), Z = wz(P.gy[i]);
      for (let t = 0; t < TRAIL; t++) { const o = (i * TRAIL + t) * 3; P.hist[o] = X; P.hist[o + 1] = Y; P.hist[o + 2] = Z; }
    }
    function stepParticles(dt) {
      const h = S.hdr, mlat = h.res * 111.2e3, clat = h.centres[S.s0][0], mlon = mlat * Math.cos(clat * Math.PI / 180);
      const secs = S.pspd * 750 * dt;                  // model seconds per frame
      S.push += dt; const shift = S.push > 0.06; if (shift) S.push = 0;
      for (let i = 0; i < NP; i++) {
        P.age[i] += dt; const ww = wind(P.gx[i], P.gy[i], P.gk[i]), u = ww[0], v = ww[1], w = ww[2];
        if (!isFinite(u) || P.age[i] > P.life[i] || P.gk[i] < S.kb - 0.01 || P.gk[i] > S.kt + 0.01) { spawn(i); continue; }
        P.gx[i] += u * secs / mlon; P.gy[i] += v * secs / mlat;
        const p = pAt(P.gk[i]) + w * secs * 0.25 / 100;   // omega (Pa/s) moves the particle in pressure, gently boosted
        P.gk[i] = kOf(p); P.sp[i] = Math.hypot(u, v);
        const o = i * TRAIL * 3; if (shift) P.hist.copyWithin(o, o + 3, o + TRAIL * 3);
        const e = o + (TRAIL - 1) * 3; P.hist[e] = wx(P.gx[i]); P.hist[e + 1] = yOf(p); P.hist[e + 2] = wz(P.gy[i]);
      }
      let n = 0;
      for (let i = 0; i < NP; i++) { const c = pcol(P.sp[i]), o = i * TRAIL * 3, fade = Math.min(1, P.age[i] / 0.6, (P.life[i] - P.age[i]) / 0.6) * 0.55;
        for (let t = 0; t < TRAIL - 1; t++) { const a0 = o + t * 3, q6 = n * 6, q8 = n * 8;
          for (let z = 0; z < 6; z++) pPos[q6 + z] = P.hist[a0 + z];
          pCol[q8] = pCol[q8 + 4] = c[0]; pCol[q8 + 1] = pCol[q8 + 5] = c[1]; pCol[q8 + 2] = pCol[q8 + 6] = c[2];
          pCol[q8 + 3] = (t / (TRAIL - 1)) * fade * 0.9; pCol[q8 + 7] = ((t + 1) / (TRAIL - 1)) * fade * 0.9; n++; } }
      pGeo.attributes.position.needsUpdate = true; pGeo.attributes.color.needsUpdate = true;
    }

    // ---- time
    function applyTime() {
      const h = S.hdr; if (!h) return;
      const t = isFinite(S.ms) ? Math.min(Math.max(S.ms, h.t[0]), h.t[h.t.length - 1]) : h.t[h.t.length - 1];
      let s = 0; while (s < h.t.length - 2 && t > h.t[s + 1]) s++;
      S.s0 = s; S.s1 = Math.min(s + 1, h.t.length - 1); S.mix = h.t[S.s1] > h.t[s] ? (t - h.t[s]) / (h.t[S.s1] - h.t[s]) : 0;
      S.A = decode(h, S.s0); S.B = decode(h, S.s1);
      if (vol) { volMat.uniforms.tA.value = texture(h, S.s0); volMat.uniforms.tB.value = texture(h, S.s1); volMat.uniforms.mixT.value = S.mix; }
      const d = new Date(t), fc = h.fcst[S.s0] || h.fcst[S.s1];
      q(".s3d-time").textContent = `${d.toISOString().slice(0, 16).replace("T", " ")} UTC${fc ? " · GFS forecast" : ""}`;
      const out = isFinite(S.ms) && (S.ms < h.t[0] - 36e5 || S.ms > h.t[h.t.length - 1] + 36e5);
      const msg = q(".s3d-msg"); msg.hidden = !out;
      if (out) msg.textContent = `The 3D data covers ${h.times[0].slice(0, 16).replace("T", " ")} to ${h.times[h.times.length - 1].slice(0, 16).replace("T", " ")} UTC. Move the timeline into that period.`;
      uniforms(); skyLight(); S.dirty = true;
    }
    function uniforms() {
      if (!vol || !S.hdr) return;
      const [a, b] = F(), vmax = a.vomax + (b.vomax - a.vomax) * S.mix, h = S.hdr, U = volMat.uniforms;
      U.thr.value.set(Math.max(8, S.vth * vmax * 1e5), S.wth, S.rth);
      U.on.value.set(+S.show.col, +S.show.up, +S.show.cloud); U.mode.value = S.style === "structure" ? 1 : 0;
      U.hasCW.value = h.hasCW ? 1 : 0; U.cwHi.value = h.cwHi; U.cth.value = S.cth;
      const v = h.vars[h.idx.vo], w = h.vars[h.idx.w]; U.rng.value.set(v.lo, v.hi, w.lo, w.hi);
      vol.visible = S.show.col || S.show.up || S.show.cloud;
      legend(vmax);
    }
    function legend(vmax) {
      const box = q(".s3d-leg"); box.hidden = !S.legend; if (!S.legend || !S.hdr) return;
      const h = S.hdr, L = [], frac = (p) => Math.log(h.levels[0] / p) / h.lnTop;
      const grad = (f, n = 12) => `linear-gradient(90deg,${Array.from({ length: n + 1 }, (_, i) => { const c = f(i / n); return `rgb(${c.map((x) => Math.round(x * 255)).join(",")}) ${(i / n * 100).toFixed(0)}%`; }).join(",")})`;
      const bar = (title, bg, ticks, unit = "") => `<div class="lg-row"><span class="lg-t">${title}</span><span class="lg-bar" style="background:${bg}"></span>
        <span class="lg-ticks">${ticks.map(([f, t]) => `<i style="left:${(f * 100).toFixed(1)}%">${t}</i>`).join("")}${unit ? `<em>${unit}</em>` : ""}</span></div>`;
      const sw = (title, bg) => `<div class="lg-row lg-sw"><span class="lg-dot" style="background:${bg}"></span><span class="lg-t">${title}</span></div>`;
      if (S.show.cloud && S.style === "clouds")
        L.push(h.hasCW ? bar("Cloud water + ice", "linear-gradient(90deg,rgba(120,140,165,.25),#9aa8ba,#ffffff)", [[0, (S.cth * 0.35).toFixed(2)], [0.25, S.cth.toFixed(2)], [1, (S.cth * 3).toFixed(2)]], "g/kg")
                       : bar("Cloud: humidity", "linear-gradient(90deg,rgba(120,140,165,.25),#9aa8ba,#ffffff)", [[0, S.rth - 12], [0.57, S.rth], [1, S.rth + 9]], "%"));
      if (S.show.col) L.push(sw(`Vortex column: spin ≥ ${Math.round(Math.max(8, S.vth * vmax * 1e5))} × 10⁻⁵ s⁻¹`, "linear-gradient(90deg,#6b249e,#ed9eff)"));
      if (S.show.up) L.push(sw(`Rising air: ≥ ${S.wth.toFixed(1)} Pa/s upward`, "linear-gradient(90deg,#ff6b3d,#ffd94d)"));
      if (S.show.cloud && S.style === "structure") L.push(sw(h.hasCW ? `Cloud: water + ice ≥ ${S.cth.toFixed(2)} g/kg` : `Moist air: humidity ≥ ${S.rth} %`, "linear-gradient(90deg,#8ca1bd,#f7faff)"));
      if (S.style === "structure" && (S.show.col || S.show.cloud || S.show.up)) L.push(`<div class="lg-row"><span class="lg-t lg-hint">Surfaces get lighter higher up; heights are on the hPa axis.</span></div>`);
      if (S.show.parts) L.push(bar("Wind (particles)", grad((x) => pcol(x * 60)), [[0, 0], [0.25, 15], [0.5, 30], [0.75, 45], [1, 60]], "m/s"));
      if (S.show.floor) L.push(bar(`Sea-level wind (${h.levels[S.kb]} hPa)`, `linear-gradient(90deg,#08193a 0%,#08193a 20%,${[0.2, 0.4, 0.6, 0.8, 1].map((x) => { const c = jet(x); return `rgb(${c.map((v) => Math.round(v * 255))}) ${x * 100}%`; }).join(",")})`,
        [[0, 0], [0.2, 12], [0.5, 30], [0.75, 45], [1, 60]], "m/s"));
      if (S.show.stream) L.push(sw(`Streamlines at ${h.levels[S.slev]} hPa`, "#ffe14d"));
      if (!vol) L.push(`<div class="lg-row"><span class="lg-t">3D surfaces need WebGL 2, which this browser does not offer.</span></div>`);
      box.innerHTML = L.join("");
    }

    // ---- terrain (live-map box): relief, colours, ground for the sky view, and what is under a tapped point
    let TER = null; const flatGeo = floor.geometry;
    const pOfH = (h) => 1000 * Math.pow(Math.max(0.05, 1 - 2.25577e-5 * Math.max(0, h)), 5.25588);   // standard atmosphere: metres to hPa
    const yOfH = (h) => (S.hdr ? H * Math.log(S.hdr.levels[0] / Math.min(S.hdr.levels[0], pOfH(h))) / S.hdr.lnTop : 0);
    function terrAt(u, v) {                           // metres at box fractions u (west to east) and v (south to north)
      const n = TER.n, gx = Math.max(0, Math.min(n - 1.001, u * (n - 1))), gy = Math.max(0, Math.min(n - 1.001, v * (n - 1))), i = gx | 0, j = gy | 0, fx = gx - i, fy = gy - j, E = TER.elev;
      return (E[j * n + i] * (1 - fx) + E[j * n + i + 1] * fx) * (1 - fy) + (E[(j + 1) * n + i] * (1 - fx) + E[(j + 1) * n + i + 1] * fx) * fy;
    }
    function hyps(e) {                                // colour for an elevation (m): sea blues, then green lowlands to brown, grey and snow
      if (e < 0) { const t = Math.min(1, -e / 5000); return [0.10 - 0.08 * t, 0.27 - 0.20 * t, 0.42 - 0.25 * t]; }
      const S_ = [[0, [0.30, 0.43, 0.22]], [400, [0.42, 0.50, 0.27]], [1200, [0.55, 0.47, 0.30]], [2500, [0.52, 0.42, 0.34]], [4000, [0.66, 0.63, 0.60]], [5200, [0.95, 0.96, 0.98]]];
      for (let k = 1; k < S_.length; k++) if (e <= S_[k][0]) { const [e0, c0] = S_[k - 1], [e1, c1] = S_[k], t = (e - e0) / (e1 - e0); return c0.map((x, i) => x + (c1[i] - x) * t); }
      return S_[S_.length - 1][1];
    }
    function relief(yb) {                             // heights on the floor mesh, never below the bottom of the box
      if (!TER || !S.hdr) return;
      const g = floor.geometry, pos = g.attributes.position, n = TER.n;
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { const e = TER.elev[(n - 1 - r) * n + c];   // mesh rows run north to south
        pos.setZ(r * n + c, Math.max(0, yOfH(Math.max(0, e)) - yb)); }
      pos.needsUpdate = true; g.computeBoundingSphere();
      const d = new Uint8Array(n * n); for (let k = 0; k < n * n; k++) d[k] = Math.round(Math.min(1, yOfH(Math.max(0, TER.elev[k])) / H) * 255);
      if (TER.tex) TER.tex.dispose();
      TER.tex = new T.DataTexture(d, n, n, T.RedFormat, T.UnsignedByteType); TER.tex.minFilter = TER.tex.magFilter = T.LinearFilter; TER.tex.unpackAlignment = 1; TER.tex.needsUpdate = true;
      if (vol) { volMat.uniforms.terr.value = TER.tex; volMat.uniforms.hasTerr.value = 1; volMat.depthTest = false; }
    }
    function setTerrain(t) {
      if (TER && TER.tex) TER.tex.dispose();
      if (!t) { TER = null; if (floor.geometry !== flatGeo) { floor.geometry.dispose(); floor.geometry = flatGeo; }
        if (vol) { volMat.uniforms.hasTerr.value = 0; volMat.depthTest = true; } S.built = ""; S.dirty = true; return; }
      TER = { n: t.n, elev: t.elev, sat: t.sat || null };
      if (floor.geometry !== flatGeo) floor.geometry.dispose();
      floor.geometry = new T.PlaneGeometry(1, 1, t.n - 1, t.n - 1);
      const W = floorCv.width, px = 2 * S.hdr.half * 111.2e3 / W;   // metres per pixel
      TER.e = new Float32Array(W * W); TER.sh = new Float32Array(W * W);
      for (let py = 0; py < W; py++) for (let pxi = 0; pxi < W; pxi++) {
        const u = pxi / (W - 1), v = 1 - py / (W - 1), e = terrAt(u, v), du = 1 / (W - 1);
        const ex = (terrAt(Math.min(1, u + du), v) - terrAt(Math.max(0, u - du), v)) / (2 * px), ey = (terrAt(u, Math.min(1, v + du)) - terrAt(u, Math.max(0, v - du))) / (2 * px);
        const k = e > 0 ? 18 : 3, nx = -ex * k, ny = -ey * k, nl = Math.hypot(nx, ny, 1);
        TER.e[py * W + pxi] = e; TER.sh[py * W + pxi] = (nx * -0.6 + ny * 0.6 + 0.75) / nl;   // light from the north-west
      }
      q(".s3d-floorseg").hidden = !TER.sat; paintFloor(); layout();
    }
    function paintFloor() {                           // the floor's colours: the satellite image (if any) or terrain colours, hill-shaded
      if (!TER) return;
      const W = floorCv.width, base = new Float32Array(W * W * 3), tc = TER.skyCv || document.createElement("canvas"); tc.width = tc.height = W;
      const tx = tc.getContext("2d"), img = tx.createImageData(W, W), useSat = TER.sat && S.floorSat !== false;
      for (let py = 0; py < W; py++) for (let pxi = 0; pxi < W; pxi++) {
        const k = py * W + pxi, sh = TER.sh[k], q3 = k * 3, o = k * 4;
        const c = useSat ? TER.sat(pxi / (W - 1), 1 - py / (W - 1)).map((x) => Math.max(0, Math.min(1, x * (0.78 + 0.32 * sh))))
                         : hyps(TER.e[k]).map((x) => Math.max(0, Math.min(1, x * (0.55 + 0.6 * sh))));
        base[q3] = c[0]; base[q3 + 1] = c[1]; base[q3 + 2] = c[2];
        img.data[o] = c[0] * 255; img.data[o + 1] = c[1] * 255; img.data[o + 2] = c[2] * 255; img.data[o + 3] = 255;
      }
      tx.putImageData(img, 0, 0); TER.base = base; TER.skyCv = tc;
      if (TER.skyTex) TER.skyTex.needsUpdate = true; else TER.skyTex = new T.CanvasTexture(tc);
      S.built = ""; S.dirty = true;
    }
    // towns and cities on the floor (live-map box): a dot for each, names for the largest; hidden behind mountains
    const placesG = new T.Group(); root.add(placesG); let PLACES = [];
    function dot(color) { const c = document.createElement("canvas"); c.width = c.height = 32; const x = c.getContext("2d");
      x.fillStyle = color; x.strokeStyle = "rgba(0,0,0,.65)"; x.lineWidth = 4; x.beginPath(); x.arc(16, 16, 9, 0, 7); x.fill(); x.stroke(); return new T.CanvasTexture(c); }
    const DOT = { big: null, small: null };
    function setPlaces(list) { PLACES = list || []; q(".s3d-placerow").hidden = !PLACES.length; buildPlaces(); }
    function buildPlaces() {
      placesG.children.slice().forEach((c) => { placesG.remove(c); if (c.material) { if (c.material.map && c.userData.own) c.material.map.dispose(); c.material.dispose(); } });
      if (!S.hdr || !PLACES.length || S.show.places === false) return;
      if (!DOT.big) { DOT.big = dot("#ffffff"); DOT.small = dot("#ffd27a"); }
      const h = S.hdr, c0 = h.centres[S.s0], yb = yOf(pAt(S.kb)), sky = !!S.sky;
      PLACES.forEach((p, i) => {
        const u = (p.lon - (c0[1] - h.half)) / (2 * h.half), v = (p.lat - (c0[0] - h.half)) / (2 * h.half); if (u < 0 || u > 1 || v < 0 || v > 1) return;
        const e = TER ? Math.max(0, terrAt(u, v)) : 0, y = yb - 0.002 + Math.max(0, (TER ? yOfH(e) : 0) - yb) + 0.006, x = (u * 2 - 1) * G.hx, z = -(v * 2 - 1) * G.hz;
        const d = new T.Sprite(new T.SpriteMaterial({ map: p.name && i < (LITE ? 8 : 14) ? DOT.big : DOT.small, transparent: true, depthTest: true, depthWrite: false, sizeAttenuation: true }));
        const ds = sky ? 0.004 : 0.022; d.scale.set(ds, ds, 1); d.position.set(x, y, z); d.renderOrder = 8; placesG.add(d);
        if (i < (LITE ? 8 : 14) && p.name) { const s = sprite(p.name, sky ? 0.012 : 0.042, "#ffffff"); s.material.depthTest = true; s.userData.own = true;
          s.position.set(x + (sky ? 0.004 : 0.016), y + (sky ? 0.002 : 0.004), z); placesG.add(s); }
      });
      S.dirty = true;
    }
    // tap the floor: what is there
    const ray = new T.Raycaster(), ndc = new T.Vector2();
    function pick(e) {
      if (!TER || !S.hdr) return false;
      const r = cv.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, cam); const hit = ray.intersectObject(floor)[0]; if (!hit || !hit.uv) return false;
      info(hit.uv.x, hit.uv.y); return true;
    }
    function terrainKind(u, v, e) {
      if (e < 0) return e > -200 ? "Shallow sea over the continental shelf" : "Open ocean";
      const d = 2 / (TER.n - 1); let lo = e, hi = e;
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) { const x = terrAt(Math.max(0, Math.min(1, u + a * d)), Math.max(0, Math.min(1, v + b * d))); lo = Math.min(lo, x); hi = Math.max(hi, x); }
      const rel = hi - Math.max(0, lo);
      if (e >= 2500) return rel < 700 ? "High plateau" : "High mountains";
      if (rel >= 1000) return "Mountains";
      if (e >= 1000) return rel < 350 ? "Plateau" : "Hills and uplands";
      if (rel >= 300) return "Hills";
      return e < 200 ? "Low coastal or river plains" : "Plains";
    }
    async function info(u, v, quiet) {
      const h = S.hdr, c = h.centres[S.s0], lat = c[0] - h.half + v * 2 * h.half, lon = c[1] - h.half + u * 2 * h.half, e = Math.round(terrAt(u, v));
      const [a, b] = F(), m = S.mix, gx = u * (h.nx - 1), gy = v * (h.ny - 1);
      let k = 0; const pg = pOfH(Math.max(0, e)); while (k < h.nz - 1 && h.levels[k] > pg) k++;             // the first height above the ground
      const U = bil(a.u, gx, gy, k) * (1 - m) + bil(b.u, gx, gy, k) * m, V = bil(a.v, gx, gy, k) * (1 - m) + bil(b.v, gx, gy, k) * m;
      const sp = Math.hypot(U, V), rh = bil(a.rh, gx, gy, k) * (1 - m) + bil(b.rh, gx, gy, k) * m;
      const k5 = Math.max(0, h.levels.indexOf(500)), w5 = bil(a.w, gx, gy, k5) * (1 - m) + bil(b.w, gx, gy, k5) * m;
      const dir = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((Math.atan2(-U, -V) * 180 / Math.PI) + 360) % 360 / 45) % 8];
      const ns = lat >= 0 ? "N" : "S", lo = ((lon + 540) % 360) - 180, ew = lo >= 0 ? "E" : "W";
      const lines = [`<b>${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lo).toFixed(2)}° ${ew}</b><span class="s3d-place"></span>`,
        e >= 0 ? `${e.toLocaleString()} m above sea level · ${terrainKind(u, v, e)}` : `Sea, ${(-e).toLocaleString()} m deep · ${terrainKind(u, v, e)}`,
        isFinite(sp) ? `Wind near the ground (${h.levels[k]} hPa): ${Math.round(sp * 3.6)} km/h from the ${dir}` : "",
        isFinite(rh) ? `Humidity there: ${Math.round(rh)} %` : "",
        isFinite(w5) ? (w5 < -0.15 ? "Air rising at 500 hPa: clouds and rain likely" : w5 > 0.1 ? "Air sinking at 500 hPa: mostly dry" : "Little vertical motion at 500 hPa") : ""].filter(Boolean);
      const box = q(".s3d-info"); q(".s3d-info-b").innerHTML = lines.map((x, i) => (i ? `<p>${x}</p>` : `<p class="s3d-info-h">${x}</p>`)).join("");
      box.hidden = !!quiet;
      if (opts.placeAt) opts.placeAt(lat, lo).then((t) => { const el = q(".s3d-place"); if (el && t) el.textContent = ` · ${t}`; S.placeTxt = t; if (quiet) skyLight(); }).catch(() => {});
      return { lat, lon: lo, e, kind: terrainKind(u, v, e) };
    }

    // ---- camera: orbit, zoom, pan (mouse, wheel, touch)
    function placeCam() {
      if (S.sky) return placeSky();
      orbit.el = Math.max(-0.15, Math.min(1.53, orbit.el)); orbit.dist = Math.max(1.4, Math.min(12, orbit.dist));
      cam.position.set(orbit.tx + orbit.dist * Math.cos(orbit.el) * Math.sin(orbit.az), orbit.ty + orbit.dist * Math.sin(orbit.el), orbit.tz + orbit.dist * Math.cos(orbit.el) * Math.cos(orbit.az));
      cam.lookAt(orbit.tx, orbit.ty, orbit.tz); S.dirty = true;
    }
    const ptr = new Map(); let pinch = 0, panMode = false, moved = false;
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
    cv.addEventListener("pointerdown", (e) => { try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not a live pointer */ } ptr.set(e.pointerId, [e.clientX, e.clientY]); panMode = e.button === 2 || e.shiftKey; moved = false;
      if (ptr.size === 2) { const [a, b] = [...ptr.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); } stopSpin(); });
    cv.addEventListener("pointermove", (e) => {
      if (!ptr.has(e.pointerId)) return; const [x0, y0] = ptr.get(e.pointerId), dx = e.clientX - x0, dy = e.clientY - y0; ptr.set(e.pointerId, [e.clientX, e.clientY]);
      if (Math.abs(dx) + Math.abs(dy) > 1) moved = true;
      if (S.sky) {
        if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          if (pinch) { if (d < pinch && SKY.fov >= 89.5) { SKY.push += (pinch - d); if (SKY.push > 120) { exitSky(); pinch = d; return; } } SKY.fov *= pinch / d; } pinch = d; }
        else { const k = SKY.fov / 72; SKY.yaw += dx * 0.0045 * k; SKY.pitch += dy * 0.0045 * k; }
        placeSky(); return;
      }
      if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch) { if (d > pinch && orbit.dist <= 1.41) { SKY.push += d - pinch; if (SKY.push > 140) { skyHere(); pinch = d; return; } }
          if (opts.onZoomOut && d < pinch && orbit.dist >= 6.9) { SKY.push += pinch - d; if (SKY.push > 140) { SKY.push = 0; pinch = d; opts.onZoomOut(); return; } }
          orbit.dist *= pinch / d; } pinch = d; pan(dx / 2, dy / 2); }
      else if (panMode) pan(dx, dy); else { orbit.az -= dx * 0.008; orbit.el += dy * 0.006; }
      placeCam(); });
    const up = (e) => { ptr.delete(e.pointerId); if (ptr.size < 2) pinch = 0; };
    cv.addEventListener("pointerup", (e) => { const tap = !moved && ptr.size === 1 && !S.sky; up(e); if (tap) pick(e); });
    cv.addEventListener("pointercancel", up);
    q(".s3d-info-x").addEventListener("click", () => { q(".s3d-info").hidden = true; });
    cv.addEventListener("wheel", (e) => { e.preventDefault();
      if (S.sky) { if (e.deltaY > 0 && SKY.fov >= 89.5) { SKY.push += e.deltaY; if (SKY.push > 260) exitSky(); return; }
        SKY.push = 0; SKY.fov *= Math.exp(e.deltaY * 0.001); placeSky(); return; }
      if (e.deltaY < 0 && orbit.dist <= 1.41) { SKY.push += -e.deltaY; if (SKY.push > 260) skyHere(); return; }   // keep zooming in: land on the surface
      if (opts.onZoomOut && e.deltaY > 0 && orbit.dist >= 6.9) { SKY.push += e.deltaY; if (SKY.push > 240) { SKY.push = 0; opts.onZoomOut(); } return; }
      SKY.push = 0; orbit.dist *= Math.exp(e.deltaY * 0.0012); placeCam(); }, { passive: false });
    function skyHere() { enterSky(orbit.tx, orbit.tz, orbit.az + Math.PI); }
    function pan(dx, dy) { const s = orbit.dist * 0.0016, ca = Math.cos(orbit.az), sa = Math.sin(orbit.az);
      orbit.tx -= (dx * ca) * s; orbit.tz -= (-dx * sa) * s; orbit.ty += dy * s * Math.cos(orbit.el); }
    cv.addEventListener("keydown", (e) => { const k = e.key; let used = true;
      if (S.sky) { if (k === "ArrowLeft") SKY.yaw += 0.08; else if (k === "ArrowRight") SKY.yaw -= 0.08; else if (k === "ArrowUp") SKY.pitch += 0.06; else if (k === "ArrowDown") SKY.pitch -= 0.06;
        else if (k === "+" || k === "=") SKY.fov *= 0.9; else if (k === "-") SKY.fov *= 1.1; else if (k === "Escape" && !isFull()) exitSky(); else used = false;
        if (used) { e.preventDefault(); placeSky(); } return; }
      if (k === "ArrowLeft") orbit.az += 0.08; else if (k === "ArrowRight") orbit.az -= 0.08; else if (k === "ArrowUp") orbit.el += 0.06; else if (k === "ArrowDown") orbit.el -= 0.06;
      else if (k === "+" || k === "=") orbit.dist *= 0.9; else if (k === "-") orbit.dist *= 1.1; else used = false;
      if (used) { e.preventDefault(); stopSpin(); placeCam(); } });
    function stopSpin() { if (S.spin) { S.spin = false; q('[data-a="spin"]').setAttribute("aria-pressed", "false"); } }

    // ---- sky view: stand at the surface and look up. The scene is flattened to about 8 times the true height
    // (instead of about 100 times) so the clouds form a sky, not towers; clouds fade into haze towards the horizon.
    const SKY = { x: 0, z: 0, yaw: 0, pitch: 0.32, fov: 72, push: 0, ys: 1 }, FOG0 = scene.fog;
    const skyYs = () => Math.min(0.25, 8 * (12 / (S.hdr.half * 111.2)) / H);
    function enterSky(x, z, yaw) {
      if (!S.hdr || S.sky) return; stopSpin(); S.sky = true; SKY.push = 0;
      SKY.x = Math.max(-0.85 * G.hx, Math.min(0.85 * G.hx, x)); SKY.z = Math.max(-0.85, Math.min(0.85, z)); SKY.yaw = yaw; SKY.pitch = 0.32; SKY.fov = 72;
      SKY.ys = skyYs(); root.scale.y = SKY.ys; cam.near = 0.0001; dome.visible = ground.visible = true; S.placeTxt = "";
      if (TER) info(SKY.x / G.hx / 2 + 0.5, -SKY.z / 2 + 0.5, true).then((r) => { S.skyGround = r; skyLight(); });
      if (LITE) renderer.setPixelRatio(1);                     // phones: the sky fills every pixel with cloud, so draw fewer of them
      if (vol) { volMat.uniforms.ys.value = SKY.ys; volMat.uniforms.skyFade.value = 1; }
      q(".s3d-skyhud").hidden = false; q('[data-a="sky"]').setAttribute("aria-pressed", "true"); host.classList.add("s3d-skymode");
      skyVis(); skyLight(); buildPlaces(); placeSky();
    }
    function exitSky() {
      if (!S.sky) return; S.sky = false; SKY.push = 0; root.scale.y = 1;
      if (LITE) renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25)); cam.near = 0.01; cam.fov = 38; cam.updateProjectionMatrix();
      dome.visible = ground.visible = false; scene.fog = FOG0;
      if (vol) { const U = volMat.uniforms; U.ys.value = 1; U.skyFade.value = 0; U.bright.value = 1; U.sunCol.value.set(1.0, 0.97, 0.92); U.skyCol.value.set(0.50, 0.60, 0.74);
        U.lightDir.value.set(0.4, 0.8, 0.45).normalize(); }
      q(".s3d-skyhud").hidden = true; q('[data-a="sky"]').setAttribute("aria-pressed", "false"); host.classList.remove("s3d-skymode");
      frame.visible = labels.visible = true; floor.visible = S.show.floor; stream.visible = plane.visible = S.show.stream; parts.visible = S.show.parts;
      floor.material.map = floorTex; floor.material.needsUpdate = true;
      orbit.tx = SKY.x * 0.6; orbit.tz = SKY.z * 0.6; orbit.dist = 1.9; buildPlaces(); placeCam();
    }
    function skyVis() {                               // from the ground the particles look like rain; the relief stays as the ground around you
      if (!S.sky) return; frame.visible = labels.visible = plane.visible = stream.visible = parts.visible = false;
      floor.visible = !!TER; if (TER) floor.material.map = TER.skyTex; floor.material.needsUpdate = true;
    }
    function placeSky() {
      SKY.pitch = Math.max(-0.25, Math.min(1.5, SKY.pitch)); SKY.fov = Math.max(20, Math.min(90, SKY.fov));
      const gy0 = TER ? Math.max(yOf(pAt(S.kb)), yOfH(Math.max(0, terrAt(SKY.x / G.hx / 2 + 0.5, -SKY.z / 2 + 0.5)))) : yOf(pAt(S.kb));
      const eye = gy0 * SKY.ys + 0.0004, cp = Math.cos(SKY.pitch);
      cam.position.set(SKY.x, eye, SKY.z); cam.lookAt(SKY.x + Math.sin(SKY.yaw) * cp, eye + Math.sin(SKY.pitch), SKY.z + Math.cos(SKY.yaw) * cp);
      if (cam.fov !== SKY.fov) { cam.fov = SKY.fov; cam.updateProjectionMatrix(); }
      dome.position.copy(cam.position); ground.position.set(SKY.x, yOf(pAt(S.kb)) * SKY.ys - 0.0002, SKY.z); S.dirty = true;
    }
    function skyPlace() {                              // latitude and longitude under your feet
      const h = S.hdr, c = h.centres[S.s0]; return [c[0] - SKY.z * h.half, c[1] + SKY.x / G.hx * h.half];
    }
    function sunAt(ms, lat, lon) {                     // solar elevation and azimuth (a simple formula, good to about a degree)
      const d = new Date(ms), doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5;
      const R = Math.PI / 180, dec = -23.44 * R * Math.cos(2 * Math.PI * (doy + 10) / 365);
      const ha = ((d.getUTCHours() + d.getUTCMinutes() / 60 + lon / 15 - 12) * 15) * R, la = lat * R;
      const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
      const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));   // from north, clockwise
      return { el, az, v: new T.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)) };   // x east, y up, z south
    }
    const mixv = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t), sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    function skyLight() {
      if (!S.sky || !S.hdr) return;
      const [lat, lon] = skyPlace(), sun = sunAt(isFinite(S.ms) ? S.ms : S.hdr.t[S.s0], lat, lon), e = Math.sin(sun.el);
      const day = sstep(-0.12, 0.12, e), tw = 1 - sstep(0, 0.32, Math.abs(e));
      skyMat.uniforms.sun.value.copy(sun.v);
      const hor = mixv([0.03, 0.05, 0.10], [0.66, 0.80, 0.94], day);
      const haze = mixv(hor, [1.0, 0.62, 0.42], tw * 0.35);
      scene.fog = new T.Fog(new T.Color(...haze), 0.25, 1.25);
      if (vol) { const U = volMat.uniforms;
        U.sunCol.value.set(...mixv([0.30, 0.34, 0.46], mixv([1.0, 0.97, 0.92], [1.0, 0.60, 0.36], tw), day));
        U.skyCol.value.set(...mixv([0.10, 0.13, 0.20], [0.50, 0.60, 0.74], day)); U.haze.value.set(...haze); U.bright.value = 0.55 + 0.45 * day;
        const l = e > 0.03 ? new T.Vector3(sun.v.x, sun.v.y / SKY.ys, sun.v.z) : new T.Vector3(0, 1, 0); U.lightDir.value.copy(l.normalize()); }
      const A = S.A, h = S.hdr; let land = 0;
      if (A && A.land) { const gx = Math.round((SKY.x / G.hx + 1) / 2 * (h.nx - 1)), gy = Math.round((-SKY.z + 1) / 2 * (h.ny - 1)); land = A.land[gy * h.nx + gx] > 0.5; }
      ground.material.color.setRGB(...(land ? [0.26, 0.33, 0.19] : [0.10, 0.27, 0.40]).map((x) => x * (0.15 + 0.85 * day)));
      const ns = lat >= 0 ? "N" : "S", ew = ((lon + 540) % 360 - 180) >= 0 ? "E" : "W", lo = Math.abs((lon + 540) % 360 - 180);
      const gr = TER && S.skyGround ? ` · ${S.skyGround.e >= 0 ? `${S.skyGround.e.toLocaleString()} m, ${S.skyGround.kind.toLowerCase()}` : "at sea"}${S.placeTxt ? `, ${S.placeTxt}` : ""}` : "";
      q(".s3d-skytxt").textContent = `Sky from ${Math.abs(lat).toFixed(1)}° ${ns}, ${lo.toFixed(1)}° ${ew}${gr} · ${e > 0 ? `sun ${Math.round(sun.el * 180 / Math.PI)}° up` : "night"} · drag to look, zoom out to leave`;
    }

    // ---- toolbar and panel
    host.querySelector(".s3d-bar").addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return; const a = b.dataset.a;
      if (a === "flow") { S.flow = !S.flow; b.setAttribute("aria-pressed", String(S.flow)); b.querySelector("span").textContent = S.flow ? "❚❚" : "▶"; }
      else if (a === "spin") { S.spin = !S.spin; b.setAttribute("aria-pressed", String(S.spin)); }
      else if (a === "sky") { if (S.sky) exitSky(); else enterSky(orbit.tx, orbit.tz, orbit.az + Math.PI); }
      else if (a === "reset") { exitSky(); Object.assign(orbit, HOME); placeCam(); }
      else if (a === "top") { exitSky(); orbit.el = 1.53; orbit.dist = Math.max(orbit.dist, 3.6); placeCam(); }
      else if (a === "side") { exitSky(); orbit.el = 0.02; placeCam(); }
      S.dirty = true;
    });
    q('[data-a="unsky"]').addEventListener("click", () => exitSky());
    host.querySelector(".s3d-tools").addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return; const a = b.dataset.a;
      if (a === "panel") { const p = q(".s3d-panel"); p.hidden = !p.hidden; b.setAttribute("aria-expanded", String(!p.hidden)); menu(false); }
      else if (a === "legend") { S.legend = !S.legend; b.setAttribute("aria-pressed", String(S.legend)); uniforms(); }
      else if (a === "rec") { if (REC.r) stopRec(); else menu(q(".s3d-menu").hidden); }
      else if (a === "full") full(!isFull());
    });
    function menu(on) { const m = q(".s3d-menu"); m.hidden = !on; q('[data-a="rec"]').setAttribute("aria-expanded", String(on));
      if (on) { q(".s3d-panel").hidden = true; q('[data-a="panel"]').setAttribute("aria-expanded", "false"); } }
    q(".s3d-menu").addEventListener("click", (e) => { const b = e.target.closest("[data-r]"); if (!b) return; menu(false);
      if (b.dataset.r === "watch") { if (isFull()) full(false); if (opts.onWatch) opts.onWatch(); return; }
      startRec(b.dataset.r === "life"); });
    q('[data-a="stop"]').addEventListener("click", () => stopRec());
    // ---- full screen (with a fallback where the browser has no element full screen, e.g. iPhone)
    const isFull = () => document.fullscreenElement === host || document.webkitFullscreenElement === host || host.classList.contains("s3d-full");
    function full(on) {
      const fsOK = host.requestFullscreen || host.webkitRequestFullscreen;
      if (on) { let r = null; try { r = fsOK ? fsOK.call(host) : null; } catch (e) { r = null; }
        if (!fsOK) host.classList.add("s3d-full"); else if (r && r.catch) r.catch(() => { host.classList.add("s3d-full"); fullUI(); }); }
      else { if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document); host.classList.remove("s3d-full"); }
      setTimeout(fullUI, 60);
    }
    function fullUI() { const on = isFull(), b = q('[data-a="full"]'); b.setAttribute("aria-pressed", String(on)); b.innerHTML = on ? ICON_EXIT : ICON_FULL;
      b.title = on ? "Leave full screen" : "Full screen"; b.setAttribute("aria-label", b.title); S.dirty = true; kick(); }
    const ICON_FULL = q('[data-a="full"]').innerHTML, ICON_EXIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';
    document.addEventListener("fullscreenchange", fullUI); document.addEventListener("webkitfullscreenchange", fullUI);
    host.addEventListener("keydown", (e) => { if (e.key === "Escape" && host.classList.contains("s3d-full")) full(false); });
    // ---- recording the canvas as a video file
    const REC = { r: null, chunks: [], t0: 0, auto: false, timer: 0 };
    const canRec = !!(cv.captureStream && window.MediaRecorder);
    if (!canRec) { q('[data-r="life"]').hidden = q('[data-r="free"]').hidden = true; }
    function pickType() { for (const t of ["video/mp4;codecs=avc1.42E01E", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"])
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) return t; return ""; }
    function startRec(auto) {
      if (!canRec || REC.r || !S.hdr) return;
      const type = pickType(), stream = cv.captureStream(30);
      try { REC.r = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 8e6 } : undefined); } catch (e) { REC.r = new MediaRecorder(stream); }
      REC.chunks = []; REC.type = REC.r.mimeType || type || "video/webm"; REC.auto = auto; REC.t0 = performance.now();
      REC.r.ondataavailable = (e) => { if (e.data && e.data.size) REC.chunks.push(e.data); };
      REC.r.onstop = save; REC.r.start(500);
      q(".s3d-recbar").hidden = false; q('[data-a="rec"]').classList.add("on");
      REC.timer = setInterval(() => { const s = Math.round((performance.now() - REC.t0) / 1000); q(".s3d-rect").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }, 500);
      if (auto) { S.autoT = S.hdr.t[0]; S.ms = S.autoT; applyTime(); }    // play the whole life at 3 storm-hours per second
      S.dirty = true; kick();
    }
    function stopRec() { if (!REC.r) return; clearInterval(REC.timer); S.autoT = null; try { REC.r.stop(); } catch (e) {} }
    function save() {
      const ext = /mp4/.test(REC.type) ? "mp4" : "webm", blob = new Blob(REC.chunks, { type: REC.type.split(";")[0] });
      const a = document.createElement("a"), name = (opts.name || "storm").replace(/[^A-Za-z0-9_-]+/g, "_");
      a.href = URL.createObjectURL(blob); a.download = `${name}_3D_${S.style}.${ext}`; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      REC.r = null; q(".s3d-recbar").hidden = true; q('[data-a="rec"]').classList.remove("on");
    }
    const out = (k, v) => { const o = q(`[data-o="${k}"]`); if (o) o.textContent = v; };
    host.querySelector(".s3d-panel").addEventListener("input", (e) => {
      const el = e.target, k = el.dataset.k; if (!k || !S.hdr) return;
      if (el.type === "checkbox") { S.show[k] = el.checked; if (k === "places") buildPlaces(); }
      else if (k === "style") setStyle(el.value);
      else if (k === "kb" || k === "kt") {
        let kb = +q('[data-k="kb"]').value, kt = +q('[data-k="kt"]').value;
        if (kt - kb < 2) { if (k === "kb") kb = Math.max(0, kt - 2); else kt = Math.min(S.hdr.nz - 1, kb + 2); q('[data-k="kb"]').value = kb; q('[data-k="kt"]').value = kt; }
        S.kb = kb; S.kt = kt; levelOutputs(); fillStreamLevels(); layout();
        for (let i = 0; i < NP; i++) if (P.gk[i] < S.kb || P.gk[i] > S.kt) spawn(i);
      }
      else if (k === "slev") S.slev = +el.value;
      else if (k === "vth") { S.vth = el.value / 100; out("vth", `${el.value} % of peak`); }
      else if (k === "wth") { S.wth = el.value / 10; out("wth", `${S.wth.toFixed(1)} Pa/s`); }
      else if (k === "rth") { S.rth = +el.value; out("rth", `${el.value} %`); out("rh", el.value); }
      else if (k === "floorsat") { S.floorSat = el.value === "sat"; paintFloor(); }
      else if (k === "cth") { S.cth = el.value / 100; out("cth", `${S.cth.toFixed(2)} g/kg`); cloudText(); }
      else if (k === "pspd") { S.pspd = +el.value; out("pspd", `×${el.value}`); }
      floor.visible = S.show.floor; parts.visible = S.show.parts; stream.visible = plane.visible = S.show.stream; skyVis();
      S.built = ""; uniforms(); S.dirty = true;
    });
    function setStyle(v) {
      S.style = v; const structure = v === "structure";
      S.show.col = structure; q('[data-k="col"]').checked = structure;
      S.show.stream = structure; q('[data-k="stream"]').checked = structure; stream.visible = plane.visible = structure; skyVis();
      strMat.opacity = structure ? 0.72 : 0.45;
      S.rth = structure ? 90 : 85; q('[data-k="rth"]').value = S.rth; out("rth", `${S.rth} %`); out("rh", S.rth);
    }
    function cloudText() { const t = q(".s3d-cloudsrc"); if (t && S.hdr && S.hdr.hasCW) t.textContent = `model cloud water and ice ≥ ${S.cth.toFixed(2)} g/kg`; }
    function levelOutputs() { out("kb", `${S.hdr.levels[S.kb]} hPa`); out("kt", `${S.hdr.levels[S.kt]} hPa`); }
    function fillStreamLevels() {
      const sel = q('[data-k="slev"]'), cur = S.slev; sel.innerHTML = "";
      for (let k = S.kb; k <= S.kt; k++) sel.append(new Option(`${S.hdr.levels[k]} hPa`, k));
      S.slev = Math.min(S.kt, Math.max(S.kb, cur)); sel.value = S.slev;
    }

    // ---- loop
    let raf = 0, last = 0, visible = true;
    new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; if (visible && S.active) kick(); }).observe(host);
    function size() { const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return false;
      const c = renderer.getSize(new T.Vector2()); if (c.x !== w || c.y !== h) { renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); S.dirty = true; } return true; }
    function frameFn(now) {
      raf = 0; if (!S.active || !visible || !S.hdr || document.hidden) return;
      const dt = Math.min(0.1, last ? (now - last) / 1000 : 0.016); last = now;
      if (!size()) { kick(); return; }
      quality(dt);
      if (S.autoT != null) {                                    // recording the whole life: move time ourselves
        S.autoT += dt * 3 * 3600e3; S.ms = Math.min(S.autoT, S.hdr.t[S.hdr.t.length - 1]); applyTime();
        if (opts.onTime) opts.onTime(S.ms);
        if (S.autoT >= S.hdr.t[S.hdr.t.length - 1] + 2e6) stopRec();
      }
      if (S.spin) { if (S.sky) { SKY.yaw += dt * 0.06; placeSky(); } else { orbit.az += dt * 0.25; placeCam(); } }
      const key = `${S.s0}|${S.s1}|${S.mix.toFixed(2)}|${S.kb}|${S.kt}|${S.slev}`;
      if (key !== S.built && now - S.lastBuild > (LITE ? 220 : 120)) { S.built = key; S.lastBuild = now; buildFloor(); buildStream(); }
      if (S.flow && S.show.parts) { stepParticles(dt); S.dirty = true; }
      if (vol && S.style === "clouds" && S.flow) { volMat.uniforms.time.value += dt; S.dirty = true; }
      if (S.dirty) { renderer.render(scene, cam); S.dirty = false; }
      kick();
    }
    const kick = () => { if (!raf) raf = requestAnimationFrame(frameFn); };
    // adaptive quality: fewer raymarch steps and pixels when frames are slow, more when there is room
    const QS = { slow: 0, fast: 0, ema: 0.016, base: Math.min(window.devicePixelRatio || 1, LITE ? 1.25 : 1.75), steps: LITE ? 72 : 170 };
    function quality(dt) {
      return;                                            // fixed quality, as on 24 Dec (no automatic lowering)
      if (REC.r) return; QS.ema = QS.ema * 0.92 + dt * 0.08;
      if (QS.ema > 1 / 22) { if (++QS.slow > 30 && S.q > 0.45) { S.q = Math.max(0.45, S.q - 0.15); apply(); QS.slow = 0; } } else QS.slow = 0;
      if (QS.ema < 1 / 50) { if (++QS.fast > 180 && S.q < 1) { S.q = Math.min(1, S.q + 0.1); apply(); QS.fast = 0; } } else QS.fast = 0;
      function apply() { renderer.setPixelRatio(Math.max(0.6, QS.base * S.q)); renderer.setSize(host.clientWidth, host.clientHeight, false);
        if (vol) volMat.uniforms.steps.value = Math.round(QS.steps * (0.5 + 0.5 * S.q)); S.dirty = true; }
    }
    new ResizeObserver(() => { S.dirty = true; kick(); }).observe(host);
    document.addEventListener("visibilitychange", () => { last = 0; kick(); });

    // ---- public
    const api = {
      async load(url, buf) {                           // buf: an ArrayBuffer already in memory (the live map builds its own box)
        if (api.url === url && S.hdr) return true;
        exitSky(); setTerrain(null); PLACES = []; buildPlaces(); q(".s3d-info").hidden = true;
        api.url = url; S.hdr = null; q(".s3d-msg").hidden = false; q(".s3d-msg").textContent = "Loading the 3D structure…";
        try {
          if (!buf) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); buf = await r.arrayBuffer(); }
          const hdr = parse(buf); if (api.url !== url) return false;
          S.hdr = hdr; G.hz = 1; G.hx = Math.cos(hdr.centres[hdr.centres.length - 1][0] * Math.PI / 180);
          const nz = hdr.nz;
          if (vol) { volMat.uniforms.lnTop.value = hdr.lnTop; volMat.uniforms.pBot.value = hdr.levels[0]; volMat.uniforms.pSpan.value = hdr.levels[0] - hdr.levels[nz - 1]; volMat.uniforms.half_.value.set(G.hx, G.hz); }
          for (const k of ["kb", "kt"]) q(`[data-k="${k}"]`).max = nz - 1;
          S.kb = 0; S.kt = nz - 1; q('[data-k="kb"]').value = 0; q('[data-k="kt"]').value = nz - 1;
          S.slev = Math.max(0, hdr.levels.indexOf(850)); levelOutputs(); fillStreamLevels();
          out("vth", `${Math.round(S.vth * 100)} % of peak`); out("wth", `${S.wth.toFixed(1)} Pa/s`); out("rth", `${S.rth} %`); out("pspd", `×${S.pspd}`);
          q('[data-a="legend"]').setAttribute("aria-pressed", String(S.legend));
          q('[data-row="cth"]').hidden = !hdr.hasCW; q('[data-row="rth"]').hidden = !!hdr.hasCW;
          out("cth", `${S.cth.toFixed(2)} g/kg`); cloudText();
          q(".s3d-msg").hidden = true; stream.visible = plane.visible = S.show.stream; floor.visible = S.show.floor; parts.visible = S.show.parts; layout(); applyTime();
          for (let i = 0; i < NP; i++) { spawn(i); P.age[i] = Math.random() * P.life[i]; }
          placeCam(); kick(); return true;
        } catch (e) {
          q(".s3d-msg").textContent = "The 3D structure for this storm could not be loaded."; return false;
        }
      },
      setTime(ms) { if (S.autoT != null) return; S.ms = ms; applyTime(); kick(); },
      setVideo(url, name) { const a = q(".s3d-dl"); a.hidden = !url; if (url) { a.href = url; a.download = `${(name || "storm").replace(/[^A-Za-z0-9_-]+/g, "_")}_3D_video.mp4`; } opts.name = name || opts.name; },
      fullscreen(on) { full(on); },
      setTerrain(t) { setTerrain(t); }, setPlaces(list) { setPlaces(list); },
      intro() {                                        // arriving from the globe: start looking straight down, then tilt to show the 3D
        exitSky(); Object.assign(orbit, { az: 0, el: 1.5, dist: 3.2, tx: 0, tz: 0 }); placeCam(); const t0 = performance.now();
        const go = (now) => { const k = Math.min(1, (now - t0) / 1400), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
          orbit.el = 1.5 + (HOME.el + 0.25 - 1.5) * e; orbit.dist = 3.2 + (2.6 - 3.2) * e; placeCam(); if (k < 1) requestAnimationFrame(go); };
        requestAnimationFrame(go);
      },
      sky(on, x, z, yaw) { if (!on) return exitSky(); enterSky(x != null ? x : orbit.tx, z != null ? z : orbit.tz, yaw != null ? yaw : orbit.az + Math.PI); },
      setActive(on) { S.active = !!on; last = 0; if (on) { S.dirty = true; kick(); } },
      range() { return S.hdr ? [S.hdr.t[0], S.hdr.t[S.hdr.t.length - 1]] : null; },
      get ready() { return !!S.hdr; },
      supported: true, webgl2: gl2,
    };
    placeCam();
    return api;
  }
  window.Storm3D = { create };
})();
