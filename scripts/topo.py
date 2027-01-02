"""Land elevation and ocean depth for a box, free and without a login.
First choice: the open elevation tiles on AWS (Terrarium PNG tiles; SRTM, GMTED, ETOPO1 and others merged), which are
fast and reliable. Fallback: NOAA ETOPO1 (1 arc-minute) through NOAA CoastWatch ERDDAP.
get(lat_top, lon_left, ny, nx, d=0.1) -> metres on the impact grid (positive land, negative sea), or None."""
import io, math
import numpy as np
import requests

TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ZOOM = 6                                   # ~2.4 km pixels at the equator, finer than the 0.1 degree grid


def terrarium_decode(rgb):
    """Terrarium encoding: metres = R * 256 + G + B / 256 - 32768."""
    rgb = np.asarray(rgb, np.float64)
    return rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768


def _tiles(lat, lon, ny, nx, sess, z=ZOOM, fetch=None):
    """Sample the tiles at the cell centres (lat: ny values, lon: nx values in -180..180)."""
    from PIL import Image
    n = 2 ** z
    lat = np.clip(lat, -85.0, 85.0)
    fx = (lon + 180) / 360 * n                                                    # fractional tile coordinates
    fy = (1 - np.log(np.tan(np.radians(lat)) + 1 / np.cos(np.radians(lat))) / math.pi) / 2 * n
    tx, ty = np.floor(fx).astype(int) % n, np.clip(np.floor(fy).astype(int), 0, n - 1)
    px, py = np.clip(((fx % 1) * 256).astype(int), 0, 255), np.clip(((fy - np.floor(fy)) * 256).astype(int), 0, 255)
    out = np.full((ny, nx), np.nan)
    cache = {}
    for yv in np.unique(ty):
        rows = np.where(ty == yv)[0]
        for xv in np.unique(tx):
            cols = np.where(tx == xv)[0]
            if (xv, yv) not in cache:
                if fetch: img = fetch(z, xv, yv)
                else:
                    r = sess.get(TILES.format(z=z, x=xv, y=yv), timeout=60); r.raise_for_status()
                    img = np.asarray(Image.open(io.BytesIO(r.content)).convert("RGB"))
                cache[(xv, yv)] = terrarium_decode(img)
            h = cache[(xv, yv)]
            out[np.ix_(rows, cols)] = h[np.ix_(py[rows], px[cols])]
    return out

ERDDAP = "https://coastwatch.pfeg.noaa.gov/erddap/griddap/etopo180.csv"


def _fetch(la0, la1, lo0, lo1, stride, sess):
    q = f"?altitude%5B({la0:.4f}):{stride}:({la1:.4f})%5D%5B({lo0:.4f}):{stride}:({lo1:.4f})%5D"
    r = sess.get(ERDDAP + q, timeout=180); r.raise_for_status()
    a = np.genfromtxt(io.StringIO(r.text), delimiter=",", skip_header=2)
    return a[:, 0], a[:, 1], a[:, 2]


def get(lat_top, lon_left, ny, nx, d=0.1, sess=None):
    sess = sess or requests.Session(); sess.headers.setdefault("User-Agent", "tc3d-site/1.0")
    try:
        lat = lat_top - (np.arange(ny) + 0.5) * d
        lon = ((lon_left + (np.arange(nx) + 0.5) * d + 180) % 360) - 180
        out = _tiles(lat, lon, ny, nx, sess, z=ZOOM if max(ny, nx) * d <= 40 else ZOOM - 1)   # big boxes: fewer, coarser tiles
        if np.isfinite(out).mean() > 0.9: return out
    except Exception as e:
        print("  elevation tiles unavailable, trying ETOPO1:", type(e).__name__, e)
    la0, la1 = lat_top - ny * d, lat_top
    lo0 = ((lon_left + 180) % 360) - 180; lo1 = lo0 + nx * d
    stride = max(1, int(round(d * 60)))
    try:
        parts = [(lo0, min(lo1, 179.98))] + ([(-180.0, lo1 - 360)] if lo1 > 180 else [])
        lat, lon, alt = [], [], []
        for a, b in parts:
            x, y, z = _fetch(max(-89.9, la0), min(89.9, la1), a, b, stride, sess); lat.append(x); lon.append(y); alt.append(z)
        lat, lon, alt = np.concatenate(lat), np.concatenate(lon), np.concatenate(alt)
    except Exception as e:
        print("  elevation (ETOPO1) unavailable:", type(e).__name__, e); return None
    out = np.full((ny, nx), np.nan)
    i = np.clip(((lat_top - lat) / d).astype(int), 0, ny - 1)
    j = np.clip(((((lon - lon_left) % 360)) / d).astype(int), 0, nx - 1)
    out[i, j] = alt
    return out
