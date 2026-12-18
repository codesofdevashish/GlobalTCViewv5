"""Contrail warming forecast for the live map: CoCiP (Contrail Cirrus Prediction, Schumann 2012) run on a grid with
pycontrails' CocipGrid (Engberg et al. 2025, GMD 18, 253) and free NOAA GFS data. No API, no key, no cost.

For each map time a hypothetical flight starts at every 1-degree point at 300, 250 and 200 hPa. CoCiP decides whether a
contrail forms (Schmidt-Appleman), follows it for up to 12 hours as it sinks, spreads, loses ice and drifts with the wind,
and integrates its radiative effect into an energy forcing per metre of flight (J/m). That is turned into the same
0-4 severity scale Google's Contrails API publishes: EF clipped to 2e7..2e8 J/m, scaled linearly to 0..4
(0 = no significant warming, 4 = severe warming). Cooling and short-lived contrails are 0.

GFS inputs per step: temperature, specific humidity, winds, vertical motion and cloud ice at 150-350 hPa, and outgoing
shortwave and longwave radiation at the top of the atmosphere. Humidity comes from specific humidity, so ice
supersaturation is not capped at 100 % (the RH field on pressure levels is).
"""
import time
import numpy as np
import pandas as pd

MET_LEVELS = [150, 200, 250, 300, 350]       # hPa: contrails start at 200-300 and sink
EMIT_LEVELS = [300.0, 250.0, 200.0]
MAP_LEVELS = [300, 200]                      # the live map's cruise heights
STEP_H, MAX_AGE_H = 6, 12
EF_LO, EF_HI = 2e7, 2e8                      # J/m, Google Contrails API severity mapping
_VARS = {"TMP": "air_temperature", "SPFH": "specific_humidity", "UGRD": "eastward_wind", "VGRD": "northward_wind",
         "VVEL": "lagrangian_tendency_of_air_pressure", "ICMR": "ice_water_mixing_ratio"}


def severity(ef):
    """Energy forcing (J/m) -> 0..4, as the Google Contrails API does. NaN stays NaN."""
    ef = np.asarray(ef, float)
    return (np.clip(ef, EF_LO, EF_HI) - EF_LO) / (EF_HI - EF_LO) * 4


def _want(fh):
    inst = {"anl"} if fh == 0 else {f"{fh} hour fcst"}
    w = [(v, f"{p} mb", inst) for p in MET_LEVELS for v in _VARS]
    if fh:                                                     # 6-hour (or 3-hour) averages ending at this step
        ave = {f"{fh - 6}-{fh} hour ave fcst", f"{fh - 3}-{fh} hour ave fcst"}
        w += [("USWRF", "top of atmosphere", ave), ("ULWRF", "top of atmosphere", ave)]
    return w


class Forecaster:
    """Downloads each GFS step once (neighbouring map times share steps) and runs CocipGrid per map time."""

    def __init__(self, fetch, sess, budget_s=900):
        self.fetch, self.sess, self.cache, self.t0, self.budget = fetch, sess, {}, time.time(), budget_s
        import pycontrails  # noqa: F401  (fails early and cleanly when the library is missing)

    def _step(self, cyc, fh):
        k = (cyc, fh)
        if k not in self.cache:
            self.cache[k] = self.fetch(cyc, fh, _want(fh), self.sess)
        return self.cache[k]

    def at(self, cyc, fh):
        """{300: (181, 360) array, 200: ...} of 0-4 severity on the map grid (lat 90..-90, lon 0..359), or None."""
        if time.time() - self.t0 > self.budget:
            print("  contrails: time budget used up, skipping the remaining times"); return None
        steps = [fh + STEP_H * k for k in range(MAX_AGE_H // STEP_H + 1)]
        F = [self._step(cyc, s) for s in steps]
        if not all(F) or any(("TMP", "250 mb") not in f or ("SPFH", "250 mb") not in f for f in F):
            print(f"  contrails: GFS inputs incomplete for {cyc:%Y-%m-%d %H}Z +{fh} h"); return None
        times = [cyc + pd.Timedelta(hours=s) for s in steps]
        ef = run_cocip(F, times)
        return None if ef is None else {p: _to_map(severity(ef[float(p)])) for p in MAP_LEVELS}


def _grid(a):
    """GFS 1-degree (lat 90..-90, lon 0..359) -> (lon -180..179, lat -90..90) as pycontrails wants."""
    a = np.asarray(a, float)[::-1, :]                         # lat ascending
    return np.roll(a, 180, axis=1).T                           # lon -180..179, then (lon, lat)


def _to_map(a):
    """(lon -180..179, lat -80..80) -> map grid (lat 90..-90, lon 0..359), NaN poleward of 80 degrees."""
    out = np.full((181, 360), np.nan)
    m = np.roll(np.asarray(a, float).T, -180, axis=1)          # (lat -80..80, lon 0..359)
    out[10:171, :] = m[::-1, :]
    return out


def run_cocip(F, times, res=1.0):
    """F: list of {(var, level): array} per time. Returns {emission level: (lon, lat) EF array in J/m}."""
    import xarray as xr
    from pycontrails import MetDataset
    from pycontrails.models.cocipgrid import CocipGrid
    from pycontrails.models.ps_model import PSGrid
    lon, lat = np.arange(-180.0, 180.0, 1.0), np.arange(-90.0, 90.1, 1.0)
    lev = np.array(MET_LEVELS, float)
    zeros = np.zeros((360, 181))
    data = {}
    for gv, name in _VARS.items():
        arr = np.empty((360, 181, lev.size, len(times)))
        for n, f in enumerate(F):
            for k, p in enumerate(MET_LEVELS):
                v = f.get((gv, f"{p} mb"))
                arr[:, :, k, n] = _grid(v) if v is not None else (zeros if gv in ("ICMR", "VVEL") else np.nan)
        data[name] = (("longitude", "latitude", "level", "time"), arr)
    met = MetDataset(xr.Dataset(data, coords=dict(longitude=lon, latitude=lat, level=lev, time=times)),
                     provider="NCEP", dataset="GFS", product="forecast")
    # radiation: each step carries the average over the 6 hours after it (the first step borrows the next file's)
    sw = np.empty((360, 181, 1, len(times))); lw = np.empty_like(sw)
    for n in range(len(times)):
        f = F[min(n + 1, len(F) - 1)]
        s, l = f.get(("USWRF", "top of atmosphere")), f.get(("ULWRF", "top of atmosphere"))
        if s is None or l is None:
            print("  contrails: top-of-atmosphere radiation missing"); return None
        sw[:, :, 0, n], lw[:, :, 0, n] = _grid(s), _grid(l)
    rad = MetDataset(xr.Dataset({"toa_upward_shortwave_flux": (("longitude", "latitude", "level", "time"), sw),
                                 "toa_upward_longwave_flux": (("longitude", "latitude", "level", "time"), lw)},
                                coords=dict(longitude=lon, latitude=lat, level=[-1.0], time=times)),
                     provider="NCEP", dataset="GFS", product="forecast")
    src = MetDataset.from_coords(longitude=np.arange(-180.0, 180.0, res), latitude=np.arange(-80.0, 80.1, res),
                                 level=EMIT_LEVELS, time=[times[0]])
    model = CocipGrid(met=met, rad=rad, aircraft_performance=PSGrid(), max_age=np.timedelta64(MAX_AGE_H, "h"),
                      dt_integration=np.timedelta64(10, "m"), humidity_scaling=None, target_split_size=100_000,
                      compute_tau_cirrus_in_model_init=False, show_progress=False)
    out = model.eval(source=src).data["ef_per_m"]
    ef = out.isel(time=0) if "time" in out.dims else out
    return {float(p): np.nan_to_num(ef.sel(level=p).transpose("longitude", "latitude").values, nan=0.0) for p in EMIT_LEVELS}
