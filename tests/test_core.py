"""Tests of the scientific core: forecast verification, storm-surge index, RI guidance, weather-file encoding, land mask."""
import os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import verify as V, impact as I, context as C, wxfields as W


def _track():
    t = pd.date_range("2026-10-20", periods=25, freq="6h")
    return [[x.strftime("%Y-%m-%dT%H:%MZ"), 14 + 0.3 * i, 88 - 0.15 * i, 40 + 3 * i] for i, x in enumerate(t)]


def test_verification_track_and_intensity_error():
    tr, v = _track(), None
    for d in range(3):
        c = pd.Timestamp("2026-10-20") + pd.Timedelta(days=d)
        fc = dict(cycle=c.strftime("%Y-%m-%dT%H:%MZ"), gfs=None,
                  mean=[[L, 14 + 0.3 * (4 * d + L / 6), 88 - 0.15 * (4 * d + L / 6) + 0.5, 40 + 3 * (4 * d + L / 6) - 5] for L in (24, 48, 72, 96, 120)])
        v = V.update(v, fc, tr)
    e = v["errors"]["mean"]["48"]
    assert e["n"] == 3 and 45 <= e["track_km"] <= 60          # 0.5 degree of longitude near 16-18 N
    assert e["wind_bias_kt"] == -5.0 and e["wind_mae_kt"] == 5.0
    assert v["errors"]["mean"]["120"]["n"] == 2                 # the last forecast's 120 h is past the track's end


def test_surge_index_prefers_shallow_low_coast():
    ny = nx = 120
    lat = 26 - (np.arange(ny) + .5) * .1; lon = 80 + (np.arange(nx) + .5) * .1; LON, LAT = np.meshgrid(lon, lat)
    elev = np.where(LON < 86.0, 2 + (86.0 - LON) * 25, -(LON - 86.0) * np.where(LAT > 21, 12, 250))
    wmax = 55 * np.exp(-((LAT - 21.5) ** 2 + (LON - 86.2) ** 2) / 2) + 55 * np.exp(-((LAT - 19.0) ** 2 + (LON - 86.2) ** 2) / 2)
    S = I.surge_index(wmax, elev)
    assert S[45, 59] > 3 * S[70, 59]                          # shallow shelf >> steep shelf, same wind
    assert S[45, 49] == 0                                     # higher ground inland
    assert (S[elev < 0] == 0).all()                           # only land cells carry the index
    assert 0 <= S.min() and S.max() <= 100


def test_ri_guidance_directions():
    model = dict(feats=["v0", "dv12", "abslat", "speed", "land", "ni"], labels=["a", "b", "c", "d", "e", "f"],
                 mean=[60, 5, 15, 15, 2.5, 0.2], std=[25, 8, 6, 8, 0.6, 0.4], intercept=-2.5, coef=[0.2, 0.9, -0.2, -0.1, 0.5, 0.0],
                 base_rate=0.08, n=1000, auc=0.8)
    fast = C.ri_guidance(model, 70, 20, 14, 12, 800, "B")["p"]
    slow = C.ri_guidance(model, 70, 0, 14, 12, 800, "B")["p"]
    near = C.ri_guidance(model, 70, 20, 14, 12, 10, "B")["p"]
    assert fast > slow and fast > near and 0 < near < 1


def test_weather_file_quantisation_round_trip():
    a = np.array([[-40.0, 0.0, 39.9, np.nan]])
    q = np.frombuffer(W._q(a, -40, 40), np.uint8)
    back = -40 + q[:3] / 254 * 80
    assert q[3] == 255 and np.allclose(back, a[0, :3], atol=80 / 254)


def test_static_land_mask():
    m = W.STATIC_LAND
    assert m.shape == (181, 360) and m[90 - 22, 88] and not m[90 - 15, 88] and not m[90, 200]


def test_equatorial_wave_filters():
    """Each Wheeler-Kiladis filter recovers its own synthetic wave and rejects the others."""
    import numpy as np, eqwaves as E
    nt = 600; t = np.arange(nt)[:, None, None]; x = np.deg2rad(E.LON)[None, None, :]; y = E.LAT[None, :, None]
    env = np.exp(-(y / 12) ** 2)
    comp = {"kel": 15 * env * np.cos(4 * x - 2 * np.pi * t / 8), "mjo": 20 * env * np.cos(2 * x - 2 * np.pi * t / 45),
            "er": 12 * env * np.cos(-5 * x - 2 * np.pi * t / 20), "mrg": 8 * (y / 10) * env * np.cos(-4 * x - 2 * np.pi * t / 4.5)}
    F = E.wk_filter(sum(comp.values()))
    for n in E.NAMES:
        assert np.corrcoef(F[n][100:500].ravel(), comp[n][100:500].ravel())[0, 1] > 0.95
        for m in E.NAMES:
            if m != n: assert abs(np.corrcoef(F[n][100:500].ravel(), comp[m][100:500].ravel())[0, 1]) < 0.05


def test_contrail_warming_scale_and_grids():
    """CoCiP energy forcing -> Google's 0-4 scale, and GFS <-> pycontrails grid layouts round-trip."""
    import contrails as CT
    s = CT.severity([-1e8, 0, 2e7, 1.1e8, 2e8, 5e8, np.nan])
    assert np.allclose(s[:6], [0, 0, 0, 2, 4, 4]) and np.isnan(s[6])
    lat = 90 - np.arange(181.0); lon = np.arange(360.0); LON, LAT = np.meshgrid(lon, lat)
    g = CT._grid(LAT * 1000 + LON)                               # (lon -180..179, lat -90..90)
    assert g.shape == (360, 181) and g[0, 0] == -90 * 1000 + 180 and g[180, 90] == 0 and g[359, 180] == 90 * 1000 + 179
    back = CT._to_map(g[:, 10:171])                              # the source grid stops at 80 degrees
    assert np.isnan(back[:10]).all() and np.isnan(back[171:]).all()
    assert np.array_equal(back[10:171], (LAT * 1000 + LON)[10:171])


def test_contrail_cocip_runs_on_gfs_layout():
    """A small CocipGrid run on made-up GFS-like fields: finite, 0-4, and warming only where the air is ice-saturated."""
    import pytest
    pytest.importorskip("pycontrails")
    import pandas as pd, contrails as CT
    lat = 90 - np.arange(181.0); lon = np.arange(360.0); LON, LAT = np.meshgrid(lon, lat)
    esi = lambda T: np.exp(9.550426 - 5723.265 / T + 3.53068 * np.log(T) - 0.00728332 * T)
    wet = (np.abs(LAT - 50) < 8)                                 # an ice-supersaturated band at 42-58 N, dry elsewhere
    def fetch(cyc, fh, want, sess):
        out = {}
        for var, lev, _ in want:
            if lev.endswith(" mb"):
                p = float(lev[:-3]); T = 218.0 + (p - 200) * 0.1 + 0 * LAT
                e = np.where(wet, 1.15, 0.3) * esi(T)
                out[(var, lev)] = {"TMP": T, "SPFH": 0.622 * e / (p * 100 - 0.378 * e), "UGRD": 0 * LAT + 10, "VGRD": 0 * LAT, "VVEL": 0 * LAT, "ICMR": 0 * LAT}[var]
            else:
                out[(var, lev)] = (0 * LAT + 0.0) if var == "USWRF" else (0 * LAT + 240.0)   # night everywhere: contrails warm
        return out
    r = CT.Forecaster(fetch, None).at(pd.Timestamp("2026-12-14 00:00"), 0)
    v = r[200]                                                   # 300 hPa is barely cold enough here
    f = np.isfinite(v)
    assert f.any() and np.nanmin(v) >= 0 and np.nanmax(v) <= 4
    assert np.nanmean(v[wet & f]) > np.nanmean(v[~wet & f]) and np.nanmax(v[~wet & f]) == 0


def test_storm_3d_cube_export(tmp_path):
    """The storm-following 3D file: header, layout, values decoded within one 8-bit step, cyclonic vorticity at the centre."""
    import json, struct
    pytest = __import__("pytest"); pytest.importorskip("xarray")
    import pandas as pd, xarray as xr
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    import tc3d.cube as CUBE
    lev = np.array([1000, 950, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200], float)
    lat = np.arange(0, 30.01, 0.25); lon = np.arange(70, 100.01, 0.25); times = pd.date_range("2026-12-12", periods=5, freq="3h")
    LAT, LON = np.meshgrid(lat, lon, indexing="ij")
    dx = (LON - 85) * 111e3 * np.cos(np.deg2rad(15)); dy = (LAT - 15) * 111e3; r = np.hypot(dx, dy) + 1
    vt = np.where(r < 50e3, 40 * r / 50e3, 40 * (50e3 / r) ** 0.5)
    shp = (len(times), len(lev)) + LAT.shape
    u = np.broadcast_to(-vt * dy / r, shp).astype("float32"); v = np.broadcast_to(vt * dx / r, shp).astype("float32")
    dims = ("time", "pressure_level", "latitude", "longitude")
    ds = xr.Dataset(dict(u=(dims, u), v=(dims, v), w=(dims, np.full(shp, -1.0, "float32")), rh=(dims, np.full(shp, 80.0, "float32")),
                         sst=(("time", "latitude", "longitude"), np.full((len(times),) + LAT.shape, 29.0, "float32")),
                         land=(("time", "latitude", "longitude"), np.zeros((len(times),) + LAT.shape, "float32")),
                         is_fcst=("time", np.zeros(len(times), "float32"))),
                    coords=dict(time=times, pressure_level=lev, latitude=lat, longitude=lon))
    src = tmp_path / "src.nc"; ds.to_netcdf(src)
    track = pd.DataFrame(dict(time=times, lat=15.0, lon=85.0))
    out = tmp_path / "cube.bin"
    res = CUBE.export(str(src), track, 1, str(out))
    assert res and res["steps"] == 3 and res["levels"][0] == 1000 and res["levels"][-1] == 200   # 00, 06 and the last (12 UTC)
    b = out.read_bytes(); n = struct.unpack("<I", b[:4])[0]; h = json.loads(b[4:4 + n])
    nx, ny, nz = h["nx"], h["ny"], h["nz"]; per = len(h["vars"]) * nz * ny * nx + len(h["sfc"]) * ny * nx
    assert len(b) - 4 - n == per * len(h["times"]) and h["centres"][0] == [15.0, 85.0]
    assert [v["name"] for v in h["vars"]] == ["u", "v", "w", "rh", "vo"]
    d = np.frombuffer(b, np.uint8, offset=4 + n)[:per]
    def var(i):
        x = h["vars"][i]; a = d[i * nz * ny * nx:(i + 1) * nz * ny * nx].reshape(nz, ny, nx).astype(float)
        return x["lo"] + a / 254 * (x["hi"] - x["lo"])
    c = nx // 2
    assert abs(var(2)[0, c, c] + 1.0) < 0.05 and abs(var(3)[5, c, c] - 80) < 0.5      # omega and RH decode within one step
    vo = var(4)
    assert vo[0, c, c] > 1e-3 and vo[0, c, c] > 10 * abs(vo[0, 0, 0])                 # strong cyclonic spin at the centre only
    assert np.hypot(var(0)[0], var(1)[0]).max() > 30                                     # the wind maximum survives the 0.5-degree grid


def test_gfs_steps_kept_between_days(tmp_path, monkeypatch):
    """Whole-life videos: analysis steps are processed once and reused on later days, even after the domain grows."""
    pytest = __import__("pytest")
    for m in ("xarray", "netCDF4", "matplotlib", "skimage", "PIL"): pytest.importorskip(m)   # the 3D video renderer's own needs
    import pandas as pd, xarray as xr
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    import tc3d.render as R
    calls = []
    def fake_read(path):
        la = np.arange(R.CFG["lat_range"][0], R.CFG["lat_range"][1] + 0.01, 0.25); lo = np.arange(R.CFG["lon_range"][0], R.CFG["lon_range"][1] + 0.01, 0.25)
        lev = np.array([900, 850, 800, 750, 700, 650, 600, 550, 500], float); z3 = np.zeros((lev.size, la.size, lo.size), "float32") + 1
        z2 = np.zeros((la.size, lo.size), "float32")
        return xr.Dataset(dict(u=(("pressure_level", "latitude", "longitude"), z3), v=(("pressure_level", "latitude", "longitude"), z3),
                               w=(("pressure_level", "latitude", "longitude"), z3), vo=(("pressure_level", "latitude", "longitude"), z3 * 1e-4),
                               rh=(("pressure_level", "latitude", "longitude"), z3 * 80), u200=(("latitude", "longitude"), z2), v200=(("latitude", "longitude"), z2),
                               sst=(("latitude", "longitude"), z2 + 29), land=(("latitude", "longitude"), z2)),
                          coords=dict(pressure_level=lev, latitude=la, longitude=lo))
    def fake_fetch(cyc, fh, out, sess): calls.append((cyc, fh)); open(out, "wb").write(b"GRIB"); return True
    monkeypatch.setattr(R, "_read_grib", fake_read); monkeypatch.setattr(R, "_fetch_nomads", fake_fetch)
    monkeypatch.setattr(R, "_cycle_available", lambda c, fh, s: True); monkeypatch.setattr(R.time if hasattr(R, "time") else __import__("time"), "sleep", lambda s: None)
    import time as _t; monkeypatch.setattr(_t, "sleep", lambda s: None)
    keep = tmp_path / "keep"
    def day(t1, latr):
        R.CFG.update(t_start="2026-12-10 00:00", t_end=t1, now=t1, lat_range=latr, lon_range=(80.0, 90.0), lon360=False,
                     data_file=str(tmp_path / "gfs.nc"), gfs_cache=str(tmp_path / "grib"), step_cache=str(keep), cube_src=None)
        R.download_gfs()
        return xr.load_dataset(tmp_path / "gfs.nc")
    d1 = day("2026-12-11 00:00", (10.0, 20.0)); n1 = len(calls)
    assert n1 == 9 and len(list(keep.glob("s_*.nc"))) == 9                     # 3-hourly over one day, all kept
    d2 = day("2026-12-12 00:00", (10.0, 24.0))                                 # a day later; the storm moved north
    assert len(calls) - n1 == 8                                                # only the new times were downloaded
    assert float(d2.latitude.max()) == 24.0 and len(d2.time) == 49             # hourly fields over two days, on the larger domain
    old = d2.u.sel(time="2026-12-10 06:00").isel(pressure_level=0)
    assert np.isnan(old.sel(latitude=23.0).values).all() and (old.sel(latitude=15.0).values == 1).all()   # kept step: NaN only in the new strip
    R.CFG.update(step_cache=None, now=None)


def test_live_map_3d_tiles(tmp_path):
    """Optional 3D view: 72 small tiles per time, the right layout, values back within one 8-bit step, a missing height filled."""
    D3 = W.D3_LEVELS; NY, NX = W.NY, W.NX
    lat = 90 - np.arange(NY)[:, None] + 0 * np.arange(NX)[None, :]; lon = 0 * lat + np.arange(NX)[None, :]
    F = {}
    for p in D3:
        if p == 600: continue                                                    # a height the server did not send
        F[("UGRD", f"{p} mb")] = (lon / 10.0 + p / 100.0).astype(float); F[("VGRD", f"{p} mb")] = lat / 3.0
        F[("VVEL", f"{p} mb")] = np.full((NY, NX), -1.0); F[("RH", f"{p} mb")] = np.full((NY, NX), 1000.0 / p * 10)
    g = lambda k: F.get(k, np.full((NY, NX), np.nan))
    land = np.zeros((NY, NX), bool); land[:, 70:90] = True
    assert W.write_3d_tiles(g, np.full((NY, NX), 28.0), land, 0, str(tmp_path)) == 1
    files = sorted(os.listdir(tmp_path)); assert len(files) == 72
    n, nz = W.D3_N, len(D3); b = np.frombuffer((tmp_path / "t0_3d_2_2.bin").read_bytes(), np.uint8)   # 30N-0N, 60E-90E
    assert b.size == (len(W.D3_VARS) * nz + len(W.D3_SFC)) * n * n
    dec = lambda i, lo, hi: lo + b[i * nz * n * n:(i + 1) * nz * n * n].reshape(nz, n, n) / 254 * (hi - lo)
    u = dec(0, -80, 80); v = dec(1, -80, 80)
    assert abs(u[0, 0, 0] - (60 / 10 + 10)) < 0.4 and abs(u[0, 0, -1] - (90 / 10 + 10)) < 0.4      # west to east, 1000 hPa first
    assert abs(v[0, 0, 0] - 0.0) < 0.4 and abs(v[0, -1, 0] - 10.0) < 0.4                            # south to north (0 N to 30 N)
    k6 = D3.index(600); assert abs(u[k6, 0, 0] - (6 + 6)) < 0.6                                     # 600 hPa filled between 700 and 500
    off = len(W.D3_VARS) * nz * n * n; landb = b[off + n * n:off + 2 * n * n].reshape(n, n)
    assert landb[0, 10:30].min() == 254 and landb[0, 0:10].max() == 0                               # land from 70 E


def test_terrain_tiles_layout(tmp_path):
    """Terrain tiles for the 3D view: int16 metres, south to north, west to east, longitudes wrapped across 180."""
    import terrain as TR
    lon = np.linspace(-180, 180, int(360 / TR.D) + 1)[None, :]; lon_e = np.where(lon >= 0, lon, lon + 360)
    bands = {r: np.linspace(60 - 30 * r, 90 - 30 * r, TR.N)[:, None] * 10 + lon_e for r in range(TR.ROWS)}   # z = 10 x lat + lon (0-360 E)
    out = dict(TR.tiles_from_bands(bands)); assert len(out) == 72 and all(len(b) == TR.N * TR.N * 2 for b in out.values())
    t = np.frombuffer(out["e_2_3.bin"], "<i2").reshape(TR.N, TR.N)                    # 0-30 N, 90-120 E
    assert (t[0, 0], t[-1, 0], t[0, -1]) == (90, 300 + 90, 120)                       # south row first, west column first
    t2 = np.frombuffer(out["e_2_6.bin"], "<i2").reshape(TR.N, TR.N)                   # 180-210 E, across the date line
    assert (t2[0, 0], t2[0, -1]) == (180, 210)


def test_equatorial_wave_hovmoller(tmp_path):
    """Learn page plot: 10S-10N mean of each filtered wave, last 90 days + forecast, int8 steps of 0.5 W m-2."""
    import json, pandas as pd, eqwaves as EQ
    today = pd.Timestamp("2026-12-20"); dates = pd.date_range(today - pd.Timedelta(days=400), today + pd.Timedelta(days=5))
    F = {n: np.zeros((len(dates), EQ.NYB, EQ.NXB)) for n in EQ.NAMES}
    F["mjo"][:, np.abs(EQ.LAT) <= 10, 36] = -20.0; F["mjo"][:, np.abs(EQ.LAT) > 10, :] = 99.0   # outside the band must not count
    src = np.where(dates > today, 3, 1)
    h = EQ.hovmoller(dates, F, src, today)
    assert len(h["dates"]) == 96 and h["dates"][-1] == "2026-12-25" and h["src"][-1] == 3 and len(h["lon"]) == 144
    assert h["fields"]["mjo"][0][36] == -40 and h["fields"]["mjo"][0][0] == 0                   # -20 W m-2 at 90 E, in 0.5 steps
    r = EQ.Result(dates, F, src, h); p = tmp_path / "hov.json"
    assert EQ.write_hovmoller(r, str(p)) and json.loads(p.read_text())["band"] == 10.0


def test_olr_fallback_and_cache(tmp_path, monkeypatch):
    """Equatorial waves: when OPeNDAP fails, the subset service (plain HTTPS) still brings the climatology and the
    observed days; both are cached, and a second run asks only for days it does not have."""
    pytest = __import__("pytest"); netCDF4 = pytest.importorskip("netCDF4")
    import pandas as pd, eqwaves as EQ
    monkeypatch.setattr(EQ, "CACHE", str(tmp_path / "olr")); monkeypatch.setattr(EQ, "PSL", str(tmp_path / "no-opendap"))
    monkeypatch.setattr(EQ, "_ca_for_netcdf", lambda: None); monkeypatch.setattr(EQ, "cdr_files", lambda sess: [])   # the record is tested below
    def nc(nt, t0, units):                                         # a small 2.5-degree OLR file, as the subset service returns it
        ds = netCDF4.Dataset("m.nc", "w", format="NETCDF3_CLASSIC", memory=1)
        ds.createDimension("time", nt); ds.createDimension("lat", 21); ds.createDimension("lon", 144)
        t = ds.createVariable("time", "f8", ("time",)); t.units = units; t[:] = np.arange(nt) + t0
        ds.createVariable("lat", "f4", ("lat",))[:] = np.arange(25, -25.1, -2.5); ds.createVariable("lon", "f4", ("lon",))[:] = np.arange(0, 360, 2.5)
        ds.createVariable("olr", "f4", ("time", "lat", "lon"))[:] = 240.0
        return bytes(ds.close())
    asked = []
    class R:
        def __init__(self, b): self.content = b
        def raise_for_status(self): pass
    class Sess:
        def get(self, url, params=None, timeout=None):
            asked.append((url, dict(params or {})))
            if "ltm" in url: return R(nc(365, 0, "days since 0001-01-01"))
            s = pd.Timestamp(params["time_start"][:10]); e = pd.Timestamp(params["time_end"][:10]); n = (e - s).days + 1
            return R(nc(n, (s - pd.Timestamp("1800-01-01")).days, "days since 1800-01-01"))
    c = EQ.climatology(Sess()); assert c.shape == (365, EQ.NYB, EQ.NXB) and np.nanmean(c) == 240.0
    n_clim = len(asked); assert EQ.climatology(Sess()) is not None and len(asked) == n_clim          # cached: no second request
    start = pd.Timestamp.now("UTC").tz_localize(None).normalize() - pd.Timedelta(days=30)
    d, a = EQ.observed(start, Sess()); assert len(d) == 31 and a.shape[1:] == (EQ.NYB, EQ.NXB)
    before = len(asked); d2, _ = EQ.observed(start, Sess())
    assert len(d2) == 31 and all(p.get("time_start", "")[:10] > str(start.date()) for _, p in asked[before:])   # only new days asked


def test_olr_record_first(tmp_path, monkeypatch):
    """Equatorial waves: NOAA's daily OLR record (yearly files listed on AWS S3) gives the 1991-2020 climatology and the
    newest days; PSL is not needed."""
    pytest = __import__("pytest"); netCDF4 = pytest.importorskip("netCDF4")
    import pandas as pd, eqwaves as EQ
    monkeypatch.setattr(EQ, "CACHE", str(tmp_path / "olr")); monkeypatch.setattr(EQ, "PSL", str(tmp_path / "no-opendap"))
    monkeypatch.setattr(EQ, "_ca_for_netcdf", lambda: None); monkeypatch.setattr(EQ, "_CDR", None); monkeypatch.setattr(EQ, "CDR_DIRS", [])
    today = pd.Timestamp.now("UTC").tz_localize(None).normalize()
    def nc(s, e):                                                  # a 1-degree record file, latitude south to north
        n = (e - s).days + 1; ds = netCDF4.Dataset("m.nc", "w", format="NETCDF3_CLASSIC", memory=1)
        ds.createDimension("time", n); ds.createDimension("lat", 180); ds.createDimension("lon", 360)
        t = ds.createVariable("time", "f8", ("time",)); t.units = "days since 1970-01-01"; t[:] = np.arange(n) + (s - pd.Timestamp("1970-01-01")).days
        ds.createVariable("lat", "f4", ("lat",))[:] = np.arange(-89.5, 90, 1.0); ds.createVariable("lon", "f4", ("lon",))[:] = np.arange(0.5, 360, 1.0)
        doy = np.array([d.dayofyear for d in pd.date_range(s, e)])
        ds.createVariable("olr", "f4", ("time", "lat", "lon"))[:] = (240 + 20 * np.sin(2 * np.pi * doy / 365.25))[:, None, None] * np.ones((1, 180, 360))
        return bytes(ds.close())
    keys = [f"data/olr-daily_v01r02_{y}0101_{y}1231.nc" for y in range(1991, 2021)] + [f"data/olr-daily_v01r02_{y}0101_{y}1231.nc" for y in range(today.year - 2, today.year)]
    pre_e = today - pd.Timedelta(days=2); keys.append(f"data/olr-daily_v01r02-preliminary_{today.year}0101_{pre_e:%Y%m%d}.nc")
    xml = ('<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated>'
           + "".join(f"<Contents><Key>{k}</Key></Contents>" for k in keys) + "</ListBucketResult>").encode()
    asked = []
    class R:
        def __init__(self, b): self.content = b; self.text = b.decode("latin1")
        def raise_for_status(self): pass
        def iter_content(self, n): yield self.content
        def __enter__(self): return self
        def __exit__(self, *a): return False
    class Sess:
        def get(self, url, params=None, timeout=None, stream=False):
            asked.append(url)
            if url.endswith(".amazonaws.com/"): return R(xml)
            name = url.rsplit("/", 1)[-1]; m = EQ.CDR_NAME.search(name); s, e = pd.Timestamp(m[4]), pd.Timestamp(m[5])
            if s.year == today.year and m[3] is None: raise AssertionError("no such file")
            return R(nc(s, e))
    c = EQ.climatology(Sess())
    assert c.shape == (365, EQ.NYB, EQ.NXB) and abs(c[0].mean() - 240 - 20 * np.sin(2 * np.pi / 365.25)) < 1.5
    assert not any("psl.noaa.gov" in u for u in asked)
    start = today - pd.Timedelta(days=EQ.HISTORY_DAYS)
    d, a = EQ.observed(start, Sess())
    assert d[-1] == pre_e and a.shape[1:] == (EQ.NYB, EQ.NXB) and len(d) >= EQ.HISTORY_DAYS - 3
    assert not any("psl.noaa.gov" in u for u in asked)


def test_small_surface_file(tmp_path):
    """The live map's quick-start file t<i>_sfa.bin holds exactly the SFA fields of t<i>_sfc.bin, byte for byte."""
    rng = np.random.default_rng(1); f = {("PRMSL", "mean sea level"): 101000 + 800 * rng.standard_normal((W.NY, W.NX)),
         ("UGRD", "10 m above ground"): 8 * rng.standard_normal((W.NY, W.NX)), ("VGRD", "10 m above ground"): 8 * rng.standard_normal((W.NY, W.NX)),
         ("TMP", "surface"): 290 + 5 * rng.standard_normal((W.NY, W.NX))}
    W.write_time(f, 0, str(tmp_path))
    full = open(tmp_path / "t0_sfc.bin", "rb").read(); small = open(tmp_path / "t0_sfa.bin", "rb").read(); n = W.NY * W.NX
    assert len(full) == len(W.SFC) * n and len(small) == len(W.SFA) * n
    for j, k in enumerate(W.SFA):
        i = W.SFC.index(k); assert small[j * n:(j + 1) * n] == full[i * n:(i + 1) * n]


def test_small_island_counted_with_surge():
    """People on an island outside every country outline still count, and the island gets a surge index."""
    import topo
    pop = np.zeros((I.NY, I.NX), np.float32); cid = np.full((I.NY, I.NX), -1, np.int16)
    r, c = int((90 - 15.05) / I.D), int((88.05 + 180) / I.D)           # a lone populated cell in the sea at 15N 88E
    pop[r, c] = 20000
    exp = dict(pop=pop, cid=cid, meta=[dict(iso3="AAA", name="A", vuln=0.6, gdppc=1000.0)])
    t = pd.date_range("2026-05-01", periods=9, freq="6h")
    tr = pd.DataFrame(dict(time=t, lat=np.linspace(13, 17, 9), lon=np.full(9, 88.0), vmax_ms=np.full(9, 50.0),
                           pmin=np.full(9, 950.0), penv=np.full(9, 1008.0), rmw_km=np.full(9, 30.0)))
    sea = lambda lat_top, lon_left, ny, nx: np.full((ny, nx), -20.0)   # shallow sea everywhere: the sample misses the island
    imp = I.compute(tr, exp, topo_fn=sea)
    assert imp["summary"]["pop64"] == 20000
    assert imp["countries"][0]["name"].startswith("Small islands")
    assert imp["summary"]["pop_surge_any"] == 20000 and imp["summary"]["surge_max"] > 5
    g = imp["grid"]; risk = np.frombuffer(__import__("base64").b64decode(imp["layers"]["risk"]), np.uint8).reshape(g["ny"], g["nx"])
    assert risk.max() > 0


def test_terrarium_tiles_sampling():
    import topo
    enc = lambda h: np.stack([np.floor((h + 32768) / 256), np.floor((h + 32768) % 256), ((h + 32768) % 1) * 256], -1)
    assert np.allclose(topo.terrarium_decode(enc(np.array([-4000.5, 0.0, 1234.25]))), [-4000.5, 0.0, 1234.25])
    out = topo._tiles(np.array([10.05, 20.0]), np.array([80.05, 90.0]), 2, 2, None, fetch=lambda z, x, y: enc(np.full((256, 256), 100.0 * x - y)))
    assert out[0, 0] == 100 * 46 - 30 and out[1, 1] == 100 * 48 - 28


def test_season_listing_from_cache(tmp_path):
    """A whole season is listed from kept TCVitals cycles without any download."""
    import storms as S
    class NoNet:
        headers = {}
        def get(self, *a, **k): raise AssertionError("no download expected")
    cyc = pd.date_range("2026-05-01", "2026-06-30 18:00", freq="6h")
    for k, c in enumerate(cyc):
        txt = ""
        if pd.Timestamp("2026-05-20") <= c <= pd.Timestamp("2026-05-27"):
            j = int((c - pd.Timestamp("2026-05-20")) / pd.Timedelta("6h"))
            txt = (f"JTWC 02B REMAL     {c:%Y%m%d} {c:%H}00 {110 + 4 * j:03d}N {935 - 2 * j:04d}E 330 035 0960 1008 0300 {20 + j:02d} 030 -999 -999 -999 -999 M\n")
        open(tmp_path / f"{c:%Y%m%d%H}.txt", "w").write(txt)
    act, ended, latest = S.find_storms(lookback_days=60, now=pd.Timestamp("2026-06-30 18:00"), sess=NoNet(), cache=str(tmp_path))
    assert not act and [s["key"] for s in ended] == ["2026_02B"] and ended[0]["name"] == "Remal" and len(ended[0]["track"]) == 29
