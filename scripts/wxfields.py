"""
Global weather fields for the live map (GFS 1-degree, NOAA, free, no key), over 8 times:
  2 days ago, yesterday (analyses), now (analysis), +1 .. +5 days (forecasts from the latest cycle).

Only the needed messages are fetched with the .idx byte index (NOMADS, then the NOAA AWS mirror).
Files (one byte per grid point; value = lo + b/254 * (hi - lo); 255 = missing; fixed ranges so time steps compare):
  public/data/wx/meta.json          times, levels, field lists and ranges
  public/data/wx/t<i>_sfc.bin       mslp, pwat, sst, u10, v10, cape, rain6 (6-hour rain; forecasts only)
  public/data/wx/t<i>_sfa.bin       mslp, u10, v10 only: loaded first so the map draws quickly; the full file follows
  public/data/wx/t<i>_l<p>.bin      u, v, hgt, rh, tmp at p hPa
  public/data/wx/t<i>_3d_<r>_<c>.bin  for the optional 3D view: u, v, w, rh at the 10 heights of D3_LEVELS, then sst and land,
                                    on a 31 x 31 tile of 30 x 30 degrees (row r from 90 N, column c from 0 E; south to north, west to east).
                                    About 40 kB each; the browser loads only the four tiles around the place being viewed.
Grid: 181 x 360, row 0 = 90 N, column 0 = 0 E. About 2.5 MB per time step, 20 MB in all.
"""
import json, os
import numpy as np
import pandas as pd
import requests

LEVELS = [1000, 850, 700, 500, 300, 200]
D3_LEVELS = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200]           # the optional 3D view: four more heights, its own small files
D3_EXTRA = [p for p in D3_LEVELS if p not in LEVELS]
D3_TILE, D3_N = 30, 31
D3_VARS = [("u", -80.0, 80.0), ("v", -80.0, 80.0), ("w", -4.0, 2.0), ("rh", 0.0, 100.0)]
D3_SFC = [("sst", -2.0, 34.0), ("land", 0.0, 1.0)]
SOURCES = ["https://noaa-gfs-bdp-pds.s3.amazonaws.com", "https://nomads.ncep.noaa.gov/pub/data/nccf/com/gfs/prod"]   # NOAA's AWS mirror first: no throttling
_BLOCKED = set()                                     # servers that redirected or throttled us: skipped for the rest of the run
NY, NX = 181, 360
SFA = ["mslp", "u10", "v10"]                       # t<i>_sfa.bin: the few surface fields the map's first view needs (about 190 kB)
SFC = ["mslp", "pwat", "sst", "u10", "v10", "cape", "rain6", "hs", "wu", "wv", "cu", "cv", "sss", "t2", "rh2", "mjo", "kel", "er", "mrg", "cw300", "cw200"]
LEV = ["u", "v", "hgt", "rh", "tmp", "w"]                                  # w: vertical motion omega (Pa/s, negative = rising)
HGT_R = {1000: (-500, 500), 850: (900, 1700), 700: (2300, 3300), 500: (4600, 6000), 300: (8000, 9900), 200: (10400, 12700)}
TMP_R = {1000: (-50, 45), 850: (-50, 35), 700: (-50, 25), 500: (-60, 5), 300: (-75, -15), 200: (-80, -30)}
RANGES = dict(cw300=(0, 4), cw200=(0, 4), mslp=(940, 1060), pwat=(0, 80), sst=(-2, 34), u10=(-40, 40), v10=(-40, 40), cape=(0, 5000), rain6=(0, 100), u=(-100, 100), v=(-100, 100), rh=(0, 100),
              w=(-3, 3), mjo=(-60, 60), kel=(-60, 60), er=(-60, 60), mrg=(-60, 60), t2=(-50, 55), rh2=(0, 100), hs=(0, 15), wu=(-1, 1), wv=(-1, 1), cu=(-2.5, 2.5), cv=(-2.5, 2.5), sss=(28, 40))
RTOFS = "https://coastwatch.pfeg.noaa.gov/erddap/griddap/ncepRtofsG2DFore3hrlyProg.csv"
_LM = os.path.join(os.path.dirname(__file__), "landmask-1deg.bin")         # 181 x 360, 1 = land (Natural Earth 1:50m, cell centres)
STATIC_LAND = (np.fromfile(_LM, np.uint8).reshape(NY, NX) > 0) if os.path.exists(_LM) else np.zeros((NY, NX), bool)


def waves(cycle, fh, sess):
    """Significant wave height (m) and the direction waves travel (unit vector) on the 1-degree grid, from GFS-Wave 0.25 degree."""
    kind = {"anl"} if fh == 0 else {f"{fh} hour fcst"}
    f = fetch_messages(cycle, fh, [("HTSGW", "surface", kind), ("DIRPW", "surface", kind)], sess, product="wave/gridded/gfswave.t{h}z.global.0p25.f{f:03d}.grib2")
    hs, dp = f.get(("HTSGW", "surface")), f.get(("DIRPW", "surface"))
    if hs is None or hs.shape != (721, 1440): return None
    def block(a):                                                   # 0.25 -> 1 degree cell means, ignoring land
        a = a[:720].reshape(180, 4, 360, 4); return np.nanmean(a, axis=(1, 3))
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        H = np.vstack([block(hs), hs[720:721, ::4]])
        if dp is not None and dp.shape == hs.shape:
            r = np.deg2rad(dp); U, V = block(-np.sin(r)), block(-np.cos(r))          # DIRPW: where waves come from; travel is opposite
            n = np.hypot(U, V); U, V = U / np.where(n > 0, n, 1), V / np.where(n > 0, n, 1)
            U = np.vstack([U, np.full((1, 360), np.nan)]); V = np.vstack([V, np.full((1, 360), np.nan)])
        else:
            U = V = np.full((NY, NX), np.nan)
    return H, U, V


NOMADS_RTOFS = "https://nomads.ncep.noaa.gov/dods/rtofs"


def _dods_ascii(text):
    """Parse a GrADS-DODS .ascii reply into {name: numpy array}."""
    out, name, rows = {}, None, []
    def flush():
        if name is not None and rows: out[name] = np.array(rows, dtype="float64")
    for line in text.splitlines():
        line = line.strip()
        if not line: continue
        if not line.startswith("[") and ", [" in line:                       # a new variable: "sss, [1][1][180][360]"
            flush(); name, rows = line.split(",")[0].strip(), []; continue
        vals = line.split(",")[1:] if line.startswith("[") else line.split(",")
        try: rows.extend(float(v) for v in vals if v.strip())
        except ValueError: pass
    flush(); return out


def currents_nomads(sess):
    """Daily surface currents and salinity from the newest RTOFS run on NOAA NOMADS, as {time: (u, v, sss)}."""
    import datetime as dt
    for back in range(3):
        day = (pd.Timestamp.now("UTC") - pd.Timedelta(days=back)).strftime("%Y%m%d")
        base = f"{NOMADS_RTOFS}/rtofs_global{day}/rtofs_glo_2ds_forecast_3hrly_prog.ascii"
        try:
            sub = "[0:8:56][0][0:12:2159][0:12:4319]"
            r = sess.get(f"{base}?u_velocity{sub},v_velocity{sub},sss{sub},time[0:8:56],lat[0:12:2159],lon[0:12:4319]", timeout=300)
            if r.status_code != 200 or "u_velocity" not in r.text[:500]: print(f"  ocean (OPeNDAP) {day}: HTTP {r.status_code}"); continue
            d = _dods_ascii(r.text); lat, lon, tt = d.get("lat"), d.get("lon"), d.get("time")
            if lat is None or lon is None or tt is None: continue
            nt, ny, nx = len(tt), len(lat), len(lon)
            times = [pd.Timestamp(dt.datetime(1, 1, 1) + dt.timedelta(days=float(x) - 2)) for x in tt]   # GrADS: days since 1-1-1
            if abs((times[0] - pd.Timestamp.now()).days) > 10: continue                                   # sanity check on the time axis
            j = np.clip(np.round(90 - lat).astype(int), 0, NY - 1); i = np.round(lon % 360).astype(int) % NX
            J, I = np.meshgrid(j, i, indexing="ij"); out = {}
            for k in range(nt):
                parts = []
                for nm in ("u_velocity", "v_velocity", "sss"):
                    a = d[nm].reshape(nt, ny, nx)[k]; a = np.where(np.abs(a) > 1e20, np.nan, a)
                    S, N = np.zeros((NY, NX)), np.zeros((NY, NX)); ok = np.isfinite(a)
                    np.add.at(S, (J[ok], I[ok]), a[ok]); np.add.at(N, (J[ok], I[ok]), 1)
                    with np.errstate(invalid="ignore", divide="ignore"): parts.append(np.where(N > 0, S / N, np.nan))
                out[times[k].floor("h")] = tuple(parts)
            print(f"  ocean currents and salinity: {len(out)} daily fields from RTOFS {day} (NOMADS)"); return out
        except Exception as e:
            print(f"  ocean (NOMADS) {day}: {type(e).__name__} {e}")
    return {}


RTOFS_HOSTS = ["https://nomads.ncep.noaa.gov/pub/data/nccf/com/rtofs/prod", "https://noaa-nws-rtofs-pds.s3.amazonaws.com"]


def _rtofs_names(fh):                                                        # RTOFS v3 names first (2026), then the older v2 names
    return [f"rtofs_glo_2ds.f{fh:03d}.nc", f"rtofs_glo_2ds_f{fh:03d}_prog.nc"]


def _pick(ds, names):
    for n in names:
        if n in ds.variables: return ds.variables[n]
    return None


def currents_netcdf(sess):
    """Daily surface currents and salinity from the official RTOFS netCDF files (NOMADS, then NOAA's AWS mirror)."""
    import netCDF4
    tried = []
    for back in range(3):
        run = (pd.Timestamp.now("UTC").tz_localize(None) - pd.Timedelta(days=back)).floor("D")
        def url_for(fh):
            for host in RTOFS_HOSTS:
                for name in _rtofs_names(fh):
                    u = f"{host}/rtofs.{run:%Y%m%d}/{name}"
                    try:
                        r = sess.head(u, timeout=30, allow_redirects=True); tried.append(f"{r.status_code} {u}")
                        if r.status_code == 200: return u
                    except Exception as e:
                        tried.append(f"{type(e).__name__} {u}")
            return None
        if not url_for(24): continue
        out, lon_lat = {}, None
        for fh in (0, 24, 48, 72, 96, 120, 144):
            u = url_for(fh) or (url_for(1) if fh == 0 else None)
            if not u: continue
            try:
                r = sess.get(u, timeout=600); r.raise_for_status()
                ds = netCDF4.Dataset("rtofs", memory=r.content)
                U, V, S = _pick(ds, ["u_velocity", "u", "uo", "ssu"]), _pick(ds, ["v_velocity", "v", "vo", "ssv"]), _pick(ds, ["sss", "salinity", "so", "SSS"])
                if lon_lat is None:
                    la, lo = _pick(ds, ["Latitude", "latitude", "lat"]), _pick(ds, ["Longitude", "longitude", "lon"])
                    la, lo = np.asarray(la[:], "float64"), np.asarray(lo[:], "float64")
                    if la.ndim == 1: lo, la = np.meshgrid(lo, la)
                    sl = (slice(None, None, 3), slice(None, None, 3))                   # every 3rd point is plenty for 1-degree means
                    J = np.clip(np.round(90 - la[sl]).astype(int), 0, NY - 1); I = np.round(lo[sl] % 360).astype(int) % NX; lon_lat = (sl, J, I)
                sl, J, I = lon_lat
                def grid(var):
                    if var is None: return np.full((NY, NX), np.nan)
                    a = np.squeeze(np.ma.filled(var[:].astype("float64"), np.nan)); a = a[(0,) * (a.ndim - 2)] if a.ndim > 2 else a
                    a = a[sl]; a = np.where(np.abs(a) > 1e3, np.nan, a); ok = np.isfinite(a); Sm, N = np.zeros((NY, NX)), np.zeros((NY, NX))
                    np.add.at(Sm, (J[ok], I[ok]), a[ok]); np.add.at(N, (J[ok], I[ok]), 1)
                    with np.errstate(invalid="ignore", divide="ignore"): return np.where(N > 0, Sm / N, np.nan)
                out[run + pd.Timedelta(hours=fh)] = (grid(U), grid(V), grid(S)); ds.close()
            except Exception as e:
                print(f"  ocean (netCDF) {u}: {type(e).__name__} {e}")
        if out:
            print(f"  ocean currents and salinity: {len(out)} daily fields from RTOFS {run:%Y-%m-%d} (netCDF)"); return out
    print("  ocean (netCDF): nothing found; tried:"); [print("   ", t) for t in tried[:12]]
    return {}


def currents(sess):
    """Daily surface currents (m/s) from NOAA RTOFS (latest run, via ERDDAP), as {time: (u, v)} on the 1-degree grid."""
    try:
        sub = "%5B0:8:63%5D%5B0%5D%5B(-78):12:(89.9)%5D%5B(74.2):12:(434.0)%5D"           # every 24 h (3-hourly steps), surface, ~1 degree
        r = sess.get(f"{RTOFS}?u_velocity{sub},v_velocity{sub},sss{sub}", timeout=300); r.raise_for_status()
        import io
        df = pd.read_csv(io.StringIO(r.text), skiprows=[1])
    except Exception as e:
        print("  ocean currents unavailable:", type(e).__name__, e); return {}
    out = {}
    for tm, g in df.groupby("time"):
        U, V, N, SS, NS = np.zeros((NY, NX)), np.zeros((NY, NX)), np.zeros((NY, NX)), np.zeros((NY, NX)), np.zeros((NY, NX))
        j_ = lambda d: np.clip(np.round(90 - d.latitude.values).astype(int), 0, NY - 1); i_ = lambda d: np.round(d.longitude.values % 360).astype(int) % NX
        c = g.dropna(subset=["u_velocity", "v_velocity"]); c = c[(c.u_velocity.abs() < 10) & (c.v_velocity.abs() < 10)]
        np.add.at(U, (j_(c), i_(c)), c.u_velocity.values); np.add.at(V, (j_(c), i_(c)), c.v_velocity.values); np.add.at(N, (j_(c), i_(c)), 1)
        if "sss" in g:                                                       # sea surface salinity (PSU)
            sv = g.dropna(subset=["sss"]); sv = sv[(sv.sss > 0) & (sv.sss < 45)]; np.add.at(SS, (j_(sv), i_(sv)), sv.sss.values); np.add.at(NS, (j_(sv), i_(sv)), 1)
        with np.errstate(invalid="ignore", divide="ignore"):
            out[pd.Timestamp(tm.replace("Z", ""))] = (np.where(N > 0, U / N, np.nan), np.where(N > 0, V / N, np.nan), np.where(NS > 0, SS / NS, np.nan))
    print(f"  ocean currents: {len(out)} daily fields from RTOFS")
    return out


def _decode(msg):
    import eccodes
    h = eccodes.codes_new_from_message(msg)
    try:
        ni, nj = eccodes.codes_get(h, "Ni"), eccodes.codes_get(h, "Nj")
        v = eccodes.codes_get_values(h).reshape(nj, ni).astype("float32")
        v[v >= 9.0e20] = np.nan; v[np.abs(v - 9999) < 1e-3] = np.nan
        if eccodes.codes_get(h, "latitudeOfFirstGridPointInDegrees") < 0: v = v[::-1]
        return v
    finally:
        eccodes.codes_release(h)


def _host(url):
    return url.split("/")[2]


def _get(sess, url, **kw):
    """GET without following redirects. Returns the response, or None (and blocks the host) when it redirects or throttles."""
    for attempt in range(2):
        try:
            r = sess.get(url, timeout=kw.pop("timeout", 120) if attempt == 0 else 120, allow_redirects=False, **kw)
        except Exception as e:
            print(f"  weather fields: {_host(url)}: {type(e).__name__} {e}"); import time; time.sleep(3); continue
        if r.status_code in (301, 302, 303, 307, 308, 403, 429):
            if _host(url) not in _BLOCKED: print(f"  weather fields: {_host(url)} answered HTTP {r.status_code}: using the other server for the rest of this run")
            _BLOCKED.add(_host(url)); return None
        if r.status_code >= 500: import time; time.sleep(3); continue
        return r
    return None


def fetch_messages(cycle, fh, want, sess, product="atmos/gfs.t{h}z.pgrb2.1p00.f{f:03d}"):
    """{(var, level): array} for one file. want: list of (var, level, kinds) with kinds a set of idx descriptions.
    Messages a server cannot give are fetched from the next one, so a step is never left incomplete."""
    d, h = f"{cycle:%Y%m%d}", f"{cycle:%H}"
    rel = product.format(h=h, f=fh)
    out, keys = {}, {(v, l) for v, l, _ in want}
    for base in SOURCES:
        if _host(base) in _BLOCKED or keys <= set(out): continue
        url = f"{base}/gfs.{d}/{h}/{rel}"
        r = _get(sess, url + ".idx", timeout=60)
        if r is None or r.status_code != 200: continue
        lines = [l.split(":") for l in r.text.strip().splitlines()]
        for i, l in enumerate(lines):
            if len(l) < 6: continue
            for var, lev, kinds in want:
                if l[3] == var and l[4] == lev and l[5] in kinds and (var, lev) not in out:
                    end = int(lines[i + 1][1]) - 1 if i + 1 < len(lines) else ""
                    g = _get(sess, url, headers={"Range": f"bytes={l[1]}-{end}"})
                    if g is None: break                                          # this server stopped answering: the next one fills the rest
                    if g.status_code in (200, 206):
                        try: out[(var, lev)] = _decode(g.content)
                        except Exception as e: print(f"  weather fields: could not decode {var} {lev}: {e}")
            if _host(base) in _BLOCKED: break
    return out


def _q(a, lo, hi, mask=None):
    a = np.asarray(a, "float64"); good = np.isfinite(a) if mask is None else (np.isfinite(a) & ~mask)
    q = np.clip(np.round((a - lo) / (hi - lo) * 254), 0, 254); q[~good] = 255
    return q.astype(np.uint8).tobytes()


def write_time(fields, i, out):
    F = fields.get
    land = F(("LAND", "surface")); land = (land > 0.5) if land is not None and land.shape == (NY, NX) else np.zeros((NY, NX), bool)
    land = land | STATIC_LAND                       # GFS 1-degree files often lack LAND: add a fixed Natural Earth 1-degree mask
    miss = np.full((NY, NX), np.nan)
    def g(k): v = F(k); return v if v is not None and v.shape == (NY, NX) else miss
    sfc = dict(mslp=g(("PRMSL", "mean sea level")) / 100, pwat=g(("PWAT", "entire atmosphere (considered as a single layer)")),
               sst=g(("TMP", "surface")) - 273.15, u10=g(("UGRD", "10 m above ground")), v10=g(("VGRD", "10 m above ground")),
               cape=g(("CAPE", "surface")), rain6=g(("APCP", "surface")), t2=g(("TMP", "2 m above ground")) - 273.15, rh2=g(("RH", "2 m above ground")))
    w = fields.get("_waves"); c = fields.get("_currents")
    sfc.update(hs=w[0] if w else miss, wu=w[1] if w else miss, wv=w[2] if w else miss, cu=c[0] if c else miss, cv=c[1] if c else miss,
               sss=c[2] if c and len(c) > 2 else miss)
    e = fields.get("_eqwaves") or {}                                            # filtered OLR anomalies (W m-2), 25S-25N
    sfc.update({k: e.get(k, miss) for k in ("mjo", "kel", "er", "mrg")})
    cw = fields.get("_contrails") or {}                                         # contrail warming severity 0-4 (CoCiP)
    sfc.update(cw300=cw.get(300, miss), cw200=cw.get(200, miss))
    blob = b"".join(_q(sfc[k], *RANGES[k], mask=(land | (sfc["sst"] < -2.5)) if k == "sst" else None) for k in SFC)
    open(os.path.join(out, f"t{i}_sfc.bin"), "wb").write(blob)
    n1 = NY * NX                                                                  # each field is one byte per grid point, in SFC order
    open(os.path.join(out, f"t{i}_sfa.bin"), "wb").write(b"".join(blob[SFC.index(k) * n1:(SFC.index(k) + 1) * n1] for k in SFA))
    try: write_3d_tiles(g, sfc["sst"], land, i, out)
    except Exception as e: print(f"::warning::3D tiles skipped for step {i} ({type(e).__name__}: {e})")
    for p in LEVELS:
        lv = dict(u=g(("UGRD", f"{p} mb")), v=g(("VGRD", f"{p} mb")), hgt=g(("HGT", f"{p} mb")), rh=g(("RH", f"{p} mb")), tmp=g(("TMP", f"{p} mb")) - 273.15,
                  w=g(("VVEL", f"{p} mb")))
        rng = dict(RANGES, hgt=HGT_R[p], tmp=TMP_R[p])
        open(os.path.join(out, f"t{i}_l{p}.bin"), "wb").write(b"".join(_q(lv[k], *rng[k]) for k in LEV))
    return int(np.isfinite(sfc["mslp"]).any())


def _fill_levels(stack, levels):
    """Fill a height that is missing everywhere by interpolating in log-pressure between the nearest heights that exist."""
    ok = [k for k in range(len(levels)) if np.isfinite(stack[k]).any()]
    if not ok: return stack
    lp = np.log(np.asarray(levels, float))
    for k in range(len(levels)):
        if k in ok: continue
        lo = [j for j in ok if j < k]; hi = [j for j in ok if j > k]
        if lo and hi:
            a, b = lo[-1], hi[0]; f = (lp[k] - lp[a]) / (lp[b] - lp[a]); stack[k] = stack[a] + (stack[b] - stack[a]) * f
        else: stack[k] = stack[(lo or hi)[-1 if lo else 0]]
    return stack


def write_3d_tiles(g, sst, land, i, out):
    """Small tiles for the optional 3D view (see the module notes). Written only when the winds exist at most heights."""
    for f in os.listdir(out):                                 # never leave an older run's tiles for this step
        if f.startswith(f"t{i}_3d_"): os.remove(os.path.join(out, f))
    have = [p for p in D3_LEVELS if np.isfinite(g(("UGRD", f"{p} mb"))).any()]
    if len(have) < 6: return 0
    key = dict(u="UGRD", v="VGRD", w="VVEL", rh="RH")
    full = {k: _fill_levels(np.stack([g((key[k], f"{p} mb")) for p in D3_LEVELS]).astype("float64"), D3_LEVELS) for k, _, _ in D3_VARS}
    sfc = dict(sst=np.where(land, np.nan, sst), land=land.astype(float))
    n, T = D3_N, D3_TILE
    for r in range(NY // T):                                  # 6 rows of tiles (the last one ends at 90 S)
        rows = np.arange(r * T, r * T + n)[::-1]              # south to north
        for c in range(NX // T):
            cols = np.arange(c * T, c * T + n) % NX
            parts = [_q(full[k][:, rows][:, :, cols], lo, hi) for k, lo, hi in D3_VARS]
            parts += [_q(sfc[k][rows][:, cols], lo, hi) for k, lo, hi in D3_SFC]
            open(os.path.join(out, f"t{i}_3d_{r}_{c}.bin"), "wb").write(b"".join(parts))
    return 1


def build(public, latest=None, sess=None):
    sess = sess or requests.Session(); sess.headers.setdefault("User-Agent", "tc3d-site/1.0")
    out = os.path.join(public, "data", "wx"); os.makedirs(out, exist_ok=True)
    now = pd.Timestamp(latest) if latest is not None else pd.Timestamp.now("UTC").tz_localize(None).floor("6h")
    inst = lambda fh: {"anl"} if fh == 0 else {f"{fh} hour fcst"}
    def want(fh):
        w = [(v, f"{p} mb", inst(fh)) for p in LEVELS for v in ("UGRD", "VGRD", "HGT", "RH", "TMP", "VVEL")]
        w += [(v, f"{p} mb", inst(fh)) for p in D3_EXTRA for v in ("UGRD", "VGRD", "RH", "VVEL")]      # the optional 3D view
        w += [(v, l, inst(fh)) for v, l in [("PRMSL", "mean sea level"), ("PWAT", "entire atmosphere (considered as a single layer)"), ("TMP", "surface"),
                                            ("LAND", "surface"), ("UGRD", "10 m above ground"), ("VGRD", "10 m above ground"), ("CAPE", "surface"),
                                            ("TMP", "2 m above ground"), ("RH", "2 m above ground")]]
        if fh: w.append(("APCP", "surface", {f"{fh - 6}-{fh} hour acc fcst"}))
        return w
    times = []
    def has(cyc, fh):                                                        # is this file published yet? (byte index only)
        for base in SOURCES:
            if _host(base) in _BLOCKED: continue
            r = _get(sess, f"{base}/gfs.{cyc:%Y%m%d}/{cyc:%H}/atmos/gfs.t{cyc:%H}z.pgrb2.1p00.f{fh:03d}.idx", timeout=30)
            if r is not None and r.status_code == 200 and "PRMSL" in r.text: return True
        return False
    cands = [now - pd.Timedelta(hours=6 * k) for k in range(5)]
    full = next((c for c in cands if has(c, 0) and has(c, 120)), None)        # newest run with all 5 forecast days
    cyc0 = full or next((c for c in cands if has(c, 0)), None)                 # else the newest analysis at least
    if cyc0 is None:
        print("::error::weather fields: no GFS 1-degree run found on NOMADS or AWS"); return None
    print(f"weather fields: using GFS {cyc0:%Y-%m-%d %H}Z{'' if full else ' (forecasts still being published)'}")
    f0 = fetch_messages(cyc0, 0, want(0), sess)
    if not f0:
        print("::error::weather fields: the analysis could not be downloaded"); return None
    CUR = currents_netcdf(sess) or currents_nomads(sess) or currents(sess)  # official netCDF files first, then OPeNDAP, then ERDDAP
    if not CUR: print("::warning::ocean currents and salinity: no source answered")
    try:
        import eqwaves as EQ
        EQW = EQ.compute(cyc0, sess)                                            # MJO, Kelvin, equatorial Rossby and MRG waves (filtered OLR)
        hp = os.path.join(out, "eqwaves_hov.json")
        if EQ.write_hovmoller(EQW, hp): print("  equatorial waves: time-longitude summary written for the Learn page")
        elif os.path.exists(hp): os.remove(hp)                                   # never show an old summary as current
    except Exception as e:
        EQW = None; print(f"::warning::equatorial waves skipped ({type(e).__name__}: {e})")
    try:
        import contrails as CT
        CON = CT.Forecaster(fetch_messages, sess)                               # contrail warming (CoCiP via pycontrails)
    except Exception as e:
        CON = None; print(f"::warning::contrail forecast skipped ({type(e).__name__}: {e})")
    plan = [(-h, cyc0 - pd.Timedelta(hours=h), 0) for h in (48, 36, 24, 12)] + [(0, cyc0, 0)] + [(fh, cyc0, fh) for fh in range(12, 121, 12)]
    for i, (off, cyc, fh) in enumerate(plan):
        try:                                                                    # one failing step must not lose the others
            f = f0 if off == 0 else fetch_messages(cyc, fh, want(fh), sess)
            if not f: print(f"::warning::weather fields: no data for {off:+d} h"); continue
            f = dict(f)
            try: f["_waves"] = waves(cyc, fh, sess)
            except Exception as e: print(f"::warning::weather fields: waves skipped at {off:+d} h ({type(e).__name__}: {e})"); f["_waves"] = None
            valid = cyc + pd.Timedelta(hours=fh)
            if CUR:                                                             # the nearest daily current field, within 12 h
                tn = min(CUR, key=lambda x: abs(x - valid))
                if abs(tn - valid) <= pd.Timedelta(hours=12): f["_currents"] = CUR[tn]
            if EQW: f["_eqwaves"] = EQW.at(valid)
            if CON:
                try: f["_contrails"] = CON.at(cyc, fh)
                except Exception as e: print(f"::warning::contrails skipped at {off:+d} h ({type(e).__name__}: {e})")
            write_time(f, len(times), out)
            times.append(dict(time=(cyc + pd.Timedelta(hours=fh)).strftime("%Y-%m-%dT%H:%MZ"), offset_h=off, kind="analysis" if fh == 0 else "forecast"))
            print(f"  weather fields: {'analysis' if fh == 0 else 'forecast'} {off:+d} h ({len(f)} messages)")
        except Exception as e:
            print(f"::warning::weather fields: step {off:+d} h failed ({type(e).__name__}: {e})")
    meta = dict(cycle=cyc0.strftime("%Y-%m-%dT%H:%MZ"), times=times, now=[t["offset_h"] for t in times].index(0) if any(t["offset_h"] == 0 for t in times) else 0,
                levels=LEVELS, sfc=SFC, sfa=SFA, lev=LEV, grid=dict(ny=NY, nx=NX, lat0=90, lon0=0, d=1),
                ranges=dict({k: list(v) for k, v in RANGES.items()}, **{f"hgt{p}": list(HGT_R[p]) for p in LEVELS}, **{f"tmp{p}": list(TMP_R[p]) for p in LEVELS}),
                source="NOAA GFS 1-degree analyses and forecasts", format="bin-v2",
                d3=dict(levels=D3_LEVELS, tile=D3_TILE, n=D3_N, rows=NY // D3_TILE, cols=NX // D3_TILE,
                        vars=[dict(name=k, lo=lo, hi=hi) for k, lo, hi in D3_VARS], sfc=[dict(name=k, lo=lo, hi=hi) for k, lo, hi in D3_SFC],
                        times=[k for k in range(len(times)) if os.path.exists(os.path.join(out, f"t{k}_3d_0_0.bin"))]))
    json.dump(meta, open(os.path.join(out, "meta.json"), "w"))
    for f in os.listdir(out):                                                   # remove files from the older format
        if f.endswith(".json") and f not in ("meta.json", "eqwaves_hov.json"): os.remove(os.path.join(out, f))
        elif "_3d_" in f and int(f[1:f.index("_")]) >= len(times): os.remove(os.path.join(out, f))   # tiles left from a longer run
    return meta
