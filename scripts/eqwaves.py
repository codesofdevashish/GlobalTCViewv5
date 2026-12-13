"""
Convectively coupled equatorial waves for the live map: the MJO, Kelvin waves, equatorial Rossby (n = 1) waves and
mixed Rossby-gravity waves, shown as filtered OLR anomalies (W m-2; negative = more deep convection).

Method (Wheeler and Kiladis 1999; real-time practice after Wheeler and Weickmann 2001):
  1. daily OLR, 25S-25N on a 2.5 degree grid, for the last ~2 years: observed NOAA OLR (PSL), then NCEP GFS top-of-
     atmosphere outgoing longwave (ULWRF, daily means of its 6-hour averages) for the days after the observations end
     and for the next 5 days;
  2. anomalies from the NOAA 1991-2020 daily climatology;
  3. a two-dimensional FFT in time and longitude at each latitude (series zero-padded after its end), keeping only the
     zonal-wavenumber / frequency region of each wave type, bounded where relevant by the shallow-water dispersion curves
     for equivalent depths of 8 and 90 m; then the inverse transform.
The total (not symmetric/antisymmetric) anomaly is filtered, as in common real-time wave monitoring.
"""
import datetime as dt
import os
import numpy as np
import pandas as pd

LAT = np.arange(-25.0, 25.01, 2.5)                 # 21 rows, south to north
LON = np.arange(0.0, 360.0, 2.5)                   # 144 columns
NYB, NXB = len(LAT), len(LON)
HISTORY_DAYS = 730
MAX_GAP_DAYS = 120                                  # GFS fills at most this many days after the observations end
CACHE = os.environ.get("TC_OLR_CACHE", ".cache/olr")
PSL = "https://psl.noaa.gov/thredds/dodsC/Datasets"
OBS_SOURCES = [f"{PSL}/olr_cdr_day/olr.day.mean.v2.nc",
               f"{PSL}/cpc_blended_olr-2.5deg/olr.cbo-2.5deg.day.mean.nc",
               f"{PSL}/interp_OLR/olr.day.mean.nc"]
LTM_SOURCES = [f"{PSL}/olr_cdr_day/olr.day.ltm.v2.1991-2020.nc",           # the v2 record's own 1991-2020 average first
               f"{PSL}/interp_OLR/olr.day.ltm.1991-2020.nc", f"{PSL}/interp_OLR/olr.day.ltm.nc"]
NAMES = ("mjo", "kel", "er", "mrg")
LAST = None                                         # the latest result, reused by the ECMWF step in the same run

# ---------------------------------------------------------------------------------------------------- filtering
A_EARTH, G, BETA = 6.371e6, 9.81, 2 * 7.292e-5 / 6.371e6


def _cpd(w):                                        # rad/s -> cycles per day
    return w / (2 * np.pi) * 86400.0


def kelvin_freq(k, h):
    return _cpd(np.sqrt(G * h) * k / A_EARTH)


def er_freq(k, h, n=1):
    c, kr = np.sqrt(G * h), k / A_EARTH
    return _cpd(-BETA * kr / (kr ** 2 + (2 * n + 1) * BETA / c))


def mrg_freq(k, h):
    c, kr = np.sqrt(G * h), k / A_EARTH
    return _cpd(kr * c / 2 + np.sqrt((kr * c / 2) ** 2 + BETA * c))


def masks(nt, nx=NXB, hmin=8.0, hmax=90.0):
    """Boolean (nt, nx) masks over the numpy FFT grid for each wave type. k > 0 is eastward, frequency nu > 0."""
    f = np.fft.fftfreq(nt)[:, None]                  # cycles per day
    s = (np.fft.fftfreq(nx) * nx)[None, :]           # zonal wavenumber
    nu = np.abs(f) + 0 * s
    k = -s * np.sign(f) + 0 * f                      # a mode exp(i 2 pi (f t + s x)) moves east when f and s have opposite signs
    with np.errstate(invalid="ignore", divide="ignore"):
        kel = (k >= 1) & (k <= 14) & (nu >= 1 / 20) & (nu <= 1 / 2.5) & (nu >= kelvin_freq(k, hmin)) & (nu <= kelvin_freq(k, hmax))
        er = (k <= -1) & (k >= -10) & (nu >= 1 / 48) & (nu <= 1 / 9.7) & (nu >= er_freq(k, hmin)) & (nu <= er_freq(k, hmax))
        mrg = (k <= -1) & (k >= -10) & (nu >= 1 / 10) & (nu <= 1 / 3) & (nu >= mrg_freq(k, hmin)) & (nu <= mrg_freq(k, hmax))
    mjo = (k >= 1) & (k <= 5) & (nu >= 1 / 96) & (nu <= 1 / 30)
    return dict(mjo=mjo, kel=kel, er=er, mrg=mrg)


def wk_filter(anom, pad=365):
    """anom: (nt, ny, nx) daily anomalies, no NaN. Returns {name: (nt, ny, nx)} filtered fields."""
    nt = anom.shape[0]
    x = np.concatenate([anom - anom.mean(axis=0), np.zeros((pad,) + anom.shape[1:])], axis=0)
    X = np.fft.fft2(x, axes=(0, 2))
    M = masks(x.shape[0], anom.shape[2])
    return {n: np.real(np.fft.ifft2(X * M[n][:, None, :], axes=(0, 2)))[:nt] for n in NAMES}


# ---------------------------------------------------------------------------------------------------- data
def regrid(arr, lat, lon):
    """Bin-average (nt, ny, nx) on any regular lat/lon grid onto the 2.5 degree tropical band."""
    lat = np.asarray(lat, float); lon = np.asarray(lon, float) % 360
    sel = np.abs(lat) <= 26.25
    a = np.asarray(arr, float)[:, sel, :]; la = lat[sel]
    J = np.clip(np.round((la + 25) / 2.5).astype(int), 0, NYB - 1); I = np.round(lon / 2.5).astype(int) % NXB
    JJ, II = np.meshgrid(J, I, indexing="ij")
    idx = (JJ * NXB + II).ravel(); ok = np.isfinite(a).reshape(a.shape[0], -1); v = np.nan_to_num(a).reshape(a.shape[0], -1)
    out = np.empty((a.shape[0], NYB * NXB))
    for t in range(a.shape[0]):
        tot = np.bincount(idx, weights=v[t] * ok[t], minlength=NYB * NXB); cnt = np.bincount(idx, weights=ok[t], minlength=NYB * NXB)
        with np.errstate(invalid="ignore", divide="ignore"): out[t] = np.where(cnt > 0, tot / cnt, np.nan)
    return out.reshape(a.shape[0], NYB, NXB)


def _times(var):
    import netCDF4
    return pd.to_datetime([str(x)[:10] for x in netCDF4.num2date(var[:], var.units, getattr(var, "calendar", "standard"))])


def observed(start):
    """(dates, olr (nt, 21, 144)) from the most recent of the PSL daily OLR datasets, or (None, None)."""
    import netCDF4
    best = None
    for url in OBS_SOURCES:
        try:
            ds = netCDF4.Dataset(url); tt = _times(ds.variables["time"])
            if best is None or tt[-1] > best[1][-1]: best = (url, tt)
            ds.close()
        except Exception as e:
            print(f"  equatorial waves: {url.rsplit('/', 1)[-1]} unavailable ({type(e).__name__}: {e})")
    if best is None: return None, None
    url, tt = best
    i0 = int(np.searchsorted(tt, start))
    ds = netCDF4.Dataset(url); lat = ds.variables["lat"][:]; lon = ds.variables["lon"][:]
    j = np.where(np.abs(lat) <= 26.5)[0]
    olr = np.ma.filled(ds.variables["olr"][i0:, j.min():j.max() + 1, :].astype(float), np.nan); ds.close()
    olr[(olr < 50) | (olr > 400)] = np.nan
    print(f"  equatorial waves: observed OLR from {url.rsplit('/', 1)[-1]}, {tt[i0].date()} to {tt[-1].date()}")
    return tt[i0:], regrid(olr, lat[j.min():j.max() + 1], lon)


def climatology():
    import netCDF4
    for url in LTM_SOURCES:
        try:
            ds = netCDF4.Dataset(url); lat = ds.variables["lat"][:]; lon = ds.variables["lon"][:]
            j = np.where(np.abs(lat) <= 26.5)[0]
            c = np.ma.filled(ds.variables["olr"][:, j.min():j.max() + 1, :].astype(float), np.nan); ds.close()
            return regrid(c, lat[j.min():j.max() + 1], lon)                  # (365 or 366, 21, 144)
        except Exception as e:
            print(f"  equatorial waves: climatology {url.rsplit('/', 1)[-1]} unavailable ({type(e).__name__}: {e})")
    return None


def _band_from_global(a):                           # 1-degree global (181, 360, lat 90..-90) -> 2.5-degree band
    lat = 90 - np.arange(a.shape[0]); lon = np.arange(a.shape[1])
    return regrid(a[None], lat, lon)[0]


def gfs_periods(cycle, fhs, sess):
    """{period midpoint: band field} of GFS top-of-atmosphere ULWRF 6-hour averages ending at the forecast hours fhs."""
    import wxfields as W
    out = {}
    for fh in fhs:
        f = W.fetch_messages(cycle, fh, [("ULWRF", "top of atmosphere", {f"{fh - 6}-{fh} hour ave fcst"})], sess)
        a = f.get(("ULWRF", "top of atmosphere")) if f else None
        if a is not None: out[cycle + pd.Timedelta(hours=fh - 3)] = _band_from_global(a)
    return out


def _daily(periods):
    days = {}
    for t, a in periods.items(): days.setdefault(t.normalize(), []).append(a)
    return {d: np.nanmean(v, axis=0) for d, v in days.items() if len(v) >= 2}


def _load_cache():
    try:
        z = np.load(os.path.join(CACHE, "gfs_olr_days.npz"))
        return {pd.Timestamp(str(d)): a for d, a in zip(z["dates"], z["data"])}
    except Exception:
        return {}


def _save_cache(c):
    try:
        os.makedirs(CACHE, exist_ok=True); keep = sorted(c)[-200:]
        np.savez_compressed(os.path.join(CACHE, "gfs_olr_days.npz"), dates=np.array([str(d.date()) for d in keep]),
                            data=np.stack([c[d] for d in keep]).astype("float32"))
    except Exception as e:
        print(f"  equatorial waves: cache not saved ({e})")


class Result:
    def __init__(self, dates, fields, src):
        self.dates, self.fields, self.src = dates, fields, src

    def at(self, valid):
        """{name: (181, 360) W m-2, NaN outside 25S-25N} for the calendar day of `valid`, or None."""
        d = pd.Timestamp(valid).normalize()
        if d not in self.dates: return None
        i = self.dates.get_loc(d)
        lat1 = 90 - np.arange(181.0); lon1 = np.arange(360.0); m = np.abs(lat1) <= 25
        pos = (lat1[m] + 25) / 2.5; j0 = np.clip(np.floor(pos).astype(int), 0, NYB - 2); w = (pos - j0)[:, None]
        out = {}
        for n in NAMES:
            b = self.fields[n][i]                                                         # (21, 144)
            bl = np.stack([np.interp(lon1, np.r_[LON, 360.0], np.r_[row, row[0]]) for row in b])   # periodic in longitude
            g = np.full((181, 360), np.nan); g[m] = (1 - w) * bl[j0] + w * bl[j0 + 1]
            out[n] = g
        return out


def compute(cycle, sess):
    """Build the wave fields for the days around a GFS cycle. Returns a Result, or None."""
    global LAST
    cycle = pd.Timestamp(cycle); today = cycle.normalize()
    start = today - pd.Timedelta(days=HISTORY_DAYS)
    clim = climatology()
    if clim is None:
        print("::warning::equatorial waves: no OLR climatology available"); return None
    od, oa = observed(start)
    obs = {d: oa[i] for i, d in enumerate(od)} if od is not None else {}
    cache = _load_cache(); added = 0
    last_obs = max(obs) if obs else start - pd.Timedelta(days=1)
    for d in pd.date_range(max(last_obs + pd.Timedelta(days=1), today - pd.Timedelta(days=MAX_GAP_DAYS)), today - pd.Timedelta(days=1)):
        if d in cache: continue
        day = _daily(gfs_periods(d, (6, 12, 18, 24), sess))                # the day's own 00 UTC run, four 6-hour averages
        if d in day: cache[d] = day[d]; added += 1
    if added: print(f"  equatorial waves: {added} new GFS days added to the cache"); _save_cache(cache)
    fc = _daily(gfs_periods(cycle, range(6, 127, 6), sess))                # today and the next 5 days
    dates = pd.date_range(start, max(list(fc) or [today]))
    olr = np.full((len(dates), NYB, NXB), np.nan); src = np.zeros(len(dates), np.int8)
    for i, d in enumerate(dates):
        if d in obs and np.isfinite(obs[d]).mean() > 0.9: olr[i] = obs[d]; src[i] = 1
        elif d in cache: olr[i] = cache[d]; src[i] = 2
        elif d in fc: olr[i] = fc[d]; src[i] = 3
    if (src > 0).sum() < 400:
        print(f"::warning::equatorial waves: only {(src > 0).sum()} days of OLR, too few to filter"); return None
    if clim.shape[0] >= 366:                                                # climatology with 29 Feb at index 59
        doy = np.array([d.dayofyear - 1 + (1 if (not d.is_leap_year and d.dayofyear > 59) else 0) for d in dates])
    else:                                                                   # 365-day climatology: 29 Feb shares 28 Feb
        doy = np.array([d.dayofyear - 1 - (1 if d.is_leap_year and d.dayofyear > 59 else 0) for d in dates])
    doy = np.clip(doy, 0, clim.shape[0] - 1)
    anom = olr - clim[doy]
    for j in range(NYB):                                                    # fill short gaps in time, then zero anomaly
        for i in range(NXB):
            s = anom[:, j, i]; ok = np.isfinite(s)
            if ok.sum() > 1 and not ok.all(): anom[:, j, i] = np.interp(np.arange(len(s)), np.where(ok)[0], s[ok])
    anom = np.nan_to_num(anom)
    F = wk_filter(anom)
    keep = dates >= today - pd.Timedelta(days=3)
    LAST = Result(dates[keep], {n: F[n][keep] for n in NAMES}, src[keep])
    print(f"  equatorial waves: filtered {len(dates)} days ({int((src == 1).sum())} observed, {int((src == 2).sum())} GFS analysis days, "
          f"{int((src == 3).sum())} GFS forecast days)")
    return LAST
