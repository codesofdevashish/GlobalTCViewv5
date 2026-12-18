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
