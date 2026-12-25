"""Land elevation and ocean depth for the optional 3D view of the live map (NOAA ETOPO1, free, no key).

Written once as small static tiles and then simply carried from one build to the next, since terrain does not change:
  public/data/terrain/meta.json        grid description
  public/data/terrain/e_<r>_<c>.bin    int16 metres (land positive, sea negative), 121 x 121 points every 0.25 degree,
                                       a 30 x 30 degree tile (row r from 90 N, column c from 0 E), rows south to north,
                                       columns west to east (the same tiling as the live map's 3D tiles). About 29 kB each.
Order of sources: the tiles already published on the site (site_url), then a local cache folder, then NOAA ERDDAP
(etopo180, 1 arc-minute, read every 15th point), one 30-degree band of latitude per request.
"""
import io, json, os, shutil
import numpy as np
import requests

ERDDAP = "https://coastwatch.pfeg.noaa.gov/erddap/griddap/etopo180.csv"
D, TILE = 0.25, 30
N = int(TILE / D) + 1                                   # 121 points, shared edges
ROWS, COLS = 180 // TILE, 360 // TILE
FILES = [f"e_{r}_{c}.bin" for r in range(ROWS) for c in range(COLS)]


def _band(la0, la1, sess):
    """Elevation (m) on a 0.25-degree grid for latitudes la0..la1 (south to north) and longitudes -180..180."""
    q = f"?altitude%5B({max(-90.0, la0):.2f}):15:({min(90.0, la1):.2f})%5D%5B(-180.0):15:(180.0)%5D"
    r = sess.get(ERDDAP + q, timeout=300); r.raise_for_status()
    a = np.genfromtxt(io.StringIO(r.text), delimiter=",", skip_header=2)
    lat, lon, z = a[:, 0], a[:, 1], a[:, 2]
    ny, nx = int(round((la1 - la0) / D)) + 1, int(round(360 / D)) + 1
    out = np.full((ny, nx), np.nan)
    i = np.clip(np.round((lat - la0) / D).astype(int), 0, ny - 1); j = np.clip(np.round((lon + 180) / D).astype(int), 0, nx - 1)
    out[i, j] = z
    return out


def tiles_from_bands(bands):
    """bands: {r: array (N, 1441) for latitudes 60-30r .. 90-30r, longitudes -180..180}. Yields (name, int16 bytes)."""
    for r in range(ROWS):
        b = bands[r]
        if b is None: continue
        b = np.where(np.isfinite(b), b, 0.0)
        for c in range(COLS):
            lon = c * TILE + np.arange(N) * D                                          # 0..360 E
            j = np.round(((lon + 180) % 360) / D).astype(int)                          # column on the band's -180..180 grid
            yield f"e_{r}_{c}.bin", np.clip(np.round(b[:, j]), -11000, 9000).astype("<i2").tobytes()


def build(public, site_url=None, cache=None, sess=None):
    out = os.path.join(public, "data", "terrain"); os.makedirs(out, exist_ok=True)
    sess = sess or requests.Session(); sess.headers.setdefault("User-Agent", "tc3d-site/1.0")
    meta = dict(d=D, n=N, tile=TILE, rows=ROWS, cols=COLS, units="m", source="NOAA ETOPO1 (1 arc-minute), every 0.25 degree")
    have = lambda d: all(os.path.exists(os.path.join(d, f)) and os.path.getsize(os.path.join(d, f)) == N * N * 2 for f in FILES)
    # 1) already published: carry it over
    if site_url:
        try:
            base = site_url.rstrip("/") + "/data/terrain/"
            if sess.get(base + "meta.json", timeout=30).ok:
                for f in FILES:
                    r = sess.get(base + f, timeout=60); r.raise_for_status()
                    if len(r.content) != N * N * 2: raise ValueError(f"{f}: {len(r.content)} bytes")
                    open(os.path.join(out, f), "wb").write(r.content)
                json.dump(meta, open(os.path.join(out, "meta.json"), "w")); print("terrain: carried over from the published site"); return meta
        except Exception as e:
            print(f"  terrain: published tiles not usable ({type(e).__name__}: {e})")
    # 2) a local cache
    if cache and have(cache):
        for f in FILES: shutil.copy(os.path.join(cache, f), os.path.join(out, f))
        json.dump(meta, open(os.path.join(out, "meta.json"), "w")); print("terrain: from the local cache"); return meta
    # 3) NOAA ERDDAP, once
    try:
        bands = {r: _band(90 - TILE * r - TILE, 90 - TILE * r, sess) for r in range(ROWS)}
    except Exception as e:
        print(f"::warning::terrain (ETOPO1) unavailable this run: {type(e).__name__}: {e}"); return None
    for name, blob in tiles_from_bands(bands):
        open(os.path.join(out, name), "wb").write(blob)
        if cache: os.makedirs(cache, exist_ok=True); open(os.path.join(cache, name), "wb").write(blob)
    json.dump(meta, open(os.path.join(out, "meta.json"), "w")); print("terrain: built from NOAA ETOPO1")
    return meta
