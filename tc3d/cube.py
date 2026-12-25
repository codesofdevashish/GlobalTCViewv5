"""Storm-following 3D data for the interactive view in Storm analysis -> 3D flows.

From the 3-hourly GFS 0.25-degree fields that the video uses (but on every height, 1000-200 hPa), this cuts a box
of +-HALF degrees around the storm centre every STEP_H hours, on a RES-degree grid, and stores winds (u, v),
vertical motion (omega), relative humidity and relative vorticity (from the winds, cyclonic positive in both
hemispheres) as 8-bit values, plus sea temperature and the land mask at the floor.

Cloud condensate (cw, cloud water + ice, kg/kg) is stored as sqrt(cw / hi) so thin cloud keeps detail.
File layout (little-endian):
  uint32  header length N
  N bytes JSON header (levels, grid, variables and their ranges, times, centres, forecast flags)
  per time: for each 3D variable nz*ny*nx bytes (level, then latitude south->north, then longitude west->east),
            then each floor variable ny*nx bytes. Byte 255 = no data; 0..254 map linearly onto [lo, hi].
"""
import json, struct
import numpy as np
import pandas as pd
import xarray as xr

HALF, RES, STEP_H = 7.0, 0.5, 6
VARS3 = [("u", -80.0, 80.0), ("v", -80.0, 80.0), ("w", -8.0, 4.0), ("rh", 0.0, 100.0), ("vo", -4e-4, 2e-3), ("cw", 0.0, 3e-3)]
SQRT = {"cw"}                                   # stored as sqrt(x/hi): fine steps for thin cloud, still reaching thick cloud
VARS2 = [("sst", 18.0, 33.0), ("land", 0.0, 1.0)]
R_EARTH = 6.371e6


def _q(a, lo, hi, sq=False):
    a = np.asarray(a, float)
    x = (np.clip(a, lo, hi) - lo) / (hi - lo)
    q = np.round((np.sqrt(x) if sq else x) * 254)
    return np.where(np.isfinite(a), q, 255).astype(np.uint8)


def vorticity(u, v, lat, lon):
    """Relative vorticity (1/s) on a regular lat-lon grid; u, v shaped (..., lat, lon)."""
    phi = np.deg2rad(lat)[:, None]
    dx = np.deg2rad(np.gradient(lon)) * R_EARTH * np.cos(phi)          # (lat, lon) metres per grid step in x
    dy = np.deg2rad(np.gradient(lat))[:, None] * R_EARTH
    dvdx = np.gradient(v, axis=-1) / dx
    dudy = np.gradient(u * np.cos(phi), axis=-2) / dy / np.cos(phi)    # spherical form of du/dy
    return dvdx - dudy


def export(src, track, hemi, out, lon_norm=lambda x: x, t0=None, t1=None):
    """src: netCDF written by render.download_gfs (cube_src). track: DataFrame time, lat, lon. Returns dict or None."""
    ds = xr.open_dataset(src)
    ds = ds.sortby("latitude").sortby("longitude").sortby("pressure_level", ascending=False)   # 1000 hPa first
    times = pd.to_datetime(ds.time.values)
    keep = [t for t in times if t.hour % STEP_H == 0 and (t0 is None or t >= pd.Timestamp(t0)) and (t1 is None or t <= pd.Timestamp(t1))]
    if times[-1] not in keep: keep.append(times[-1])                # always end on the latest field
    if len(keep) < 2: return None
    tr = track.sort_values("time"); tt = tr.time.values.astype("datetime64[s]").astype(float)
    lon_tr = np.unwrap(np.deg2rad(lon_norm(tr.lon.values))); lon_tr = np.rad2deg(lon_tr)
    lev = ds.pressure_level.values.astype(float)
    lat, lon = ds.latitude.values, ds.longitude.values
    n = int(round(2 * HALF / RES)) + 1
    off = np.linspace(-HALF, HALF, n)
    hdr = dict(v=1, levels=[int(p) for p in lev], nx=n, ny=n, nz=len(lev), res=RES, half=HALF, step_h=STEP_H, hemi=int(hemi),
               vars=[dict(name=k, lo=lo, hi=hi, **({"enc": "sqrt"} if k in SQRT else {})) for k, lo, hi in VARS3], sfc=[dict(name=k, lo=lo, hi=hi) for k, lo, hi in VARS2],
               times=[], centres=[], fcst=[], source="NCEP GFS 0.25 deg (analyses and 3-hour forecasts)")
    blobs = []
    for t in keep:
        x = float(np.datetime64(t, "s").astype(float))
        if x < tt[0] - 6 * 3600 or x > tt[-1] + 6 * 3600: continue
        clat = float(np.interp(x, tt, tr.lat.values)); clon = float(lon_norm(np.interp(x, tt, lon_tr)))
        d = ds.sel(time=t)
        u, v = d.u.values, d.v.values
        vo = vorticity(u, v, lat, lon) * (1 if hemi >= 0 else -1)
        box = dict(latitude=xr.DataArray(clat + off, dims="y"), longitude=xr.DataArray(clon + off, dims="x"))
        cw = d.cw if "cw" in d else xr.full_like(d.u, np.nan)
        sub = xr.Dataset(dict(u=d.u, v=d.v, w=d.w, rh=d.rh, vo=(d.u.dims, vo), cw=cw)).interp(**box)
        parts = [_q(sub[k].transpose("pressure_level", "y", "x").values, lo, hi, k in SQRT) for k, lo, hi in VARS3]
        sfc = d[["sst", "land"]].interp(**box)
        parts += [_q(sfc[k].transpose("y", "x").values, lo, hi) for k, lo, hi in VARS2]
        blobs.append(b"".join(p.tobytes() for p in parts))
        hdr["times"].append(t.strftime("%Y-%m-%dT%H:%MZ")); hdr["centres"].append([round(clat, 3), round(clon, 3)])
        hdr["fcst"].append(int(float(d.is_fcst.values) > 0) if "is_fcst" in d else 0)
    if len(blobs) < 2: return None
    h = json.dumps(hdr, separators=(",", ":")).encode()
    with open(out, "wb") as f:
        f.write(struct.pack("<I", len(h))); f.write(h); f.write(b"".join(blobs))
    return dict(steps=len(blobs), levels=hdr["levels"], bytes=4 + len(h) + sum(map(len, blobs)))
