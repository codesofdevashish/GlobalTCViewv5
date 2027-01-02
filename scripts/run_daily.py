#!/usr/bin/env python3
"""
Daily job (run by GitHub Actions):
  1. find every active tropical cyclone in the world (NCEP TCVitals)
  2. for each: download GFS 0.25 deg for its region, render the 3D flow video
  3. delete all downloaded data and frames straight away
  4. carry forward videos of past storms from the live site (archive)
  5. write public/ = website + videos + storms.json   <- the ONLY thing that gets hosted
"""
import argparse, json, math, os, shutil, sys, time, traceback
import numpy as np
import pandas as pd
import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "scripts"))
import storms as S
import narrative as N
import impact as I
import forecast as F
import context as C
import extras as X
import wxfields as W
import towncast as TC
import topo as TOPO
import verify as V
import tc3d.render as R
import tc3d.cube as CUBE


def _domain(track, pad=9.0, min_span=22.0):
    lat = track.lat.values; lon = track.lon.values
    lon180 = ((lon + 180) % 360) - 180; lon360 = lon % 360
    use360 = np.ptp(lon360) < np.ptp(lon180)                 # dateline storms
    lo = lon360 if use360 else lon180
    la0, la1 = lat.min() - pad, lat.max() + pad
    lo0, lo1 = lo.min() - pad, lo.max() + pad
    if la1 - la0 < min_span: c = (la0 + la1) / 2; la0, la1 = c - min_span / 2, c + min_span / 2
    if lo1 - lo0 < min_span: c = (lo0 + lo1) / 2; lo0, lo1 = c - min_span / 2, c + min_span / 2
    la0, la1 = max(la0, -65.0), min(la1, 65.0)
    return (round(la0), round(la1)), (math.floor(lo0), math.ceil(lo1)), bool(use360)


GFS_KEEP = os.path.expanduser(os.environ.get("TC_GFS_CACHE", os.path.join(ROOT, ".cache", "gfs")))   # kept between days
MEM_LIMIT = float(os.environ.get("TC_MEM_GB", "4")) * 1e9      # rough ceiling for one storm's fields in memory


def _keep_domain(key, latr, lonr, use360):
    """The domain only grows over a storm's life, so steps kept from earlier days stay usable. Stored with the steps."""
    path = os.path.join(GFS_KEEP, key, "domain.json")
    try:
        old = json.load(open(path))
        if old.get("use360") == use360:
            latr = (min(latr[0], old["lat"][0]), max(latr[1], old["lat"][1])); lonr = (min(lonr[0], old["lon"][0]), max(lonr[1], old["lon"][1]))
    except Exception:
        pass
    os.makedirs(os.path.dirname(path), exist_ok=True)
    json.dump(dict(lat=list(latr), lon=list(lonr), use360=use360), open(path, "w"))
    return latr, lonr


def render_storm(st, latest, work, public, max_days, hero=False, no_video=False):
    key = st["key"]; wdir = os.path.join(work, key)
    t_end = min(st["last_seen"], latest).floor("3h")
    t_start = max(st["first_seen"].floor("3h"), t_end - pd.Timedelta(days=max_days))      # the whole life, up to max_days
    if t_end - t_start < pd.Timedelta(hours=12):
        t_start = t_end - pd.Timedelta(hours=12)
    tr = st["track"]; tr = tr[(tr.time >= t_start - pd.Timedelta("6h")) & (tr.time <= t_end + pd.Timedelta("6h"))]
    latr, lonr, use360 = _domain(tr)
    latr, lonr = _keep_domain(key, latr, lonr, use360)
    npts = ((latr[1] - latr[0]) * 4 + 1) * ((lonr[1] - lonr[0]) * 4 + 1)
    hours = (t_end - t_start) / pd.Timedelta("1h")
    if npts * hours * 9 * 6 * 4 * 2.5 > MEM_LIMIT:          # a very long storm over a very large area: start later
        h_ok = int(MEM_LIMIT / (npts * 9 * 6 * 4 * 2.5)) // 3 * 3
        t_start = t_end - pd.Timedelta(hours=max(120, h_ok))
        print(f"  whole life too large for memory here; video starts {t_start:%d %b %H}Z")
    peak_ms = float(tr.vmax_ms.max())
    R._LAND = None                                             # reset coastline cache per storm
    R._CTX.clear()
    R.CFG.update(
        storm_name=f"{st['label']} {st['name']} ({st['sid']})" if st["name"] != st["sid"] else f"{st['label']} {st['sid']}",
        t_start=str(t_start), t_end=str(t_end), lat_range=latr, lon_range=lonr, lon360=use360,
        hemi=1 if tr.lat.mean() >= 0 else -1, track_df=tr.copy(),
        vmax=float(np.clip(math.ceil(peak_ms * 1.2 / 10) * 10, 30, 80)),
        data_file=os.path.join(wdir, "gfs.nc"), gfs_cache=os.path.join(wdir, "cache"), cube_src=os.path.join(wdir, "cube_src.nc"),
        step_cache=None if no_video else os.path.join(GFS_KEEP, key),
        frame_dir=os.path.join(wdir, "frames"),
        out_mp4=os.path.join(public, "videos", f"{key}.mp4"),
        out_poster=os.path.join(public, "videos", f"{key}.jpg"),
        out_diag=os.path.join(public, "data", "storms", f"{key}.json"))
    os.makedirs(wdir, exist_ok=True)
    try:
        R.download_gfs(step_h=6 if no_video else 3)              # archive backfill: 6-hourly analyses are enough for the 3D view
        ds = R.load(R.CFG["data_file"])
        R.LAST_DIAG = None
        R.render(ds, no_video=no_video)
        tt = pd.to_datetime(ds.time.values)
        diag_keep = R.LAST_DIAG
        cube = None                                # storm-following 3D fields for the interactive view
        try:
            if os.path.exists(R.CFG["cube_src"]):
                os.makedirs(os.path.join(public, "cubes"), exist_ok=True)
                res = CUBE.export(R.CFG["cube_src"], tr, R.CFG["hemi"], os.path.join(public, "cubes", f"{key}.bin"), lon_norm=R._lon_norm, t0=t_start, t1=t_end)
                if res: cube = f"cubes/{key}.bin"; print(f"  3D view: {res['steps']} steps, {len(res['levels'])} heights, {res['bytes'] / 1e6:.1f} MB")
        except Exception:
            traceback.print_exc()
        if hero:                                   # cinematic backdrop for the opening of the site
            try:
                saved = {k: R.CFG[k] for k in ("clean", "figsize", "dpi", "frame_dir", "out_mp4", "out_poster", "out_diag", "show_tilt", "show_shear") if k in R.CFG}
                R.CFG.update(clean=True, figsize=(16, 9), dpi=120, frame_dir=os.path.join(wdir, "hero_frames"),
                             out_mp4=os.path.join(public, "videos", "hero.mp4"), out_poster=os.path.join(public, "videos", "hero.jpg"),
                             out_diag=None, show_tilt=False, show_shear=False)
                R._CTX.clear(); R.render(ds)
                print("  hero film written")
            except Exception:
                traceback.print_exc()
            finally:
                R.CFG.update(saved); R.CFG["clean"] = False; R.LAST_DIAG = diag_keep
        rain = None                                # GFS rainfall over the storm's tracked life, for the impact layer
        try:
            full = st["track"]; keep = {k: R.CFG[k] for k in ("lat_range", "lon_range")}
            lo = full.lon.values % 360 if use360 else full.lon.values
            R.CFG.update(lat_range=(max(-75, float(full.lat.min()) - 7), min(75, float(full.lat.max()) + 7)),
                         lon_range=(float(lo.min()) - 7, float(lo.max()) + 7))
            r0 = max(full.time.min(), t_end - pd.Timedelta(days=10))
            rain = R.download_precip(r0, t_end, cache=os.path.join(wdir, "rain"))
        except Exception:
            traceback.print_exc()
        finally:
            R.CFG.update(keep)
        return dict(window_start=tt[0].strftime("%Y-%m-%dT%H:%MZ"), window_end=tt[-1].strftime("%Y-%m-%dT%H:%MZ"), _rain=rain,
                    **({"cube": cube} if cube else {}))
    finally:
        shutil.rmtree(wdir, ignore_errors=True)                 # delete data + frames immediately


def _json_track(tr):
    return [[t.strftime("%Y-%m-%dT%H:%MZ"), round(float(a), 2), round(float(o), 2), round(float(v) * 1.944)]
            for t, a, o, v in zip(tr.time, tr.lat, tr.lon, tr.vmax_ms)]


def _ri_any(tr, thr_kt=30):
    tt = tr.time.values.astype("datetime64[h]").astype(int); v = tr.vmax_ms.values * 1.944
    for i, t in enumerate(tt):
        j = np.where(np.abs(tt - (t + 24)) <= 3)[0]
        if len(j) and (v[j] - v[i]).max() >= thr_kt:
            return True
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--site-url", default="", help="live site, used to carry forward archived videos")
    ap.add_argument("--public", default=os.path.join(ROOT, "public"))
    ap.add_argument("--work", default=os.path.join(ROOT, "work"))
    ap.add_argument("--max-days", type=float, default=21, help="longest video window (days); shorter storms get their whole life")
    ap.add_argument("--max-storms", type=int, default=12)
    ap.add_argument("--archive-max", type=int, default=40)
    ap.add_argument("--include-invests", action="store_true")
    ap.add_argument("--exposure", default=os.environ.get("TC_EXPOSURE", os.path.expanduser("~/.cache/tc-exposure")),
                    help="folder prepared by scripts/fetch_exposure.py")
    ap.add_argument("--max-backfill", type=int, default=20, help="most archived storms given an impact layer per day")
    ap.add_argument("--max-new-archive", type=int, default=6, help="most ended storms rendered fresh per day")
    ap.add_argument("--backfill-years", default="auto", help="seasons to complete in the archive (e.g. 2026 or 2025,2026); "
                    "auto = this year and last year; none = off")
    ap.add_argument("--backfill-minutes", type=float, default=45, help="time per run for adding past storms (3D view, no video)")
    ap.add_argument("--backfill-max", type=int, default=8, help="most past storms added per run")
    a = ap.parse_args()
    EXP = I.load_exposure(a.exposure)                                     # population, countries, vulnerability

    shutil.rmtree(a.public, ignore_errors=True)
    shutil.copytree(os.path.join(ROOT, "site"), a.public)
    # ---- the live map first: the newest GFS run, before anything slow (storms, videos) can delay it
    try:
        wm = W.build(a.public, None)
        if wm: TC.build(a.public, pd.Timestamp(wm["cycle"].replace("Z", "")))   # 5-day rain, wind and sea for coastal towns
        else: print("::warning::live map: no new GFS fields this run")
        try:
            import ecmwf as EC
            EC.build(a.public)                                              # second model: ECMWF IFS open data
        except Exception:
            traceback.print_exc(); print("::warning::ECMWF step failed (the map keeps GFS)")
    except Exception:
        traceback.print_exc(); print("::warning::live map step failed")
    try:                                                                    # terrain for the live map's 3D view: built once, then carried over
        import terrain as TERR
        TERR.build(a.public, a.site_url, cache=os.path.join(ROOT, ".cache", "terrain"))
    except Exception:
        traceback.print_exc(); print("::warning::terrain step failed (the 3D view keeps a flat floor)")
    os.makedirs(os.path.join(a.public, "videos"), exist_ok=True); os.makedirs(os.path.join(a.public, "data"), exist_ok=True)
    build = pd.Timestamp.now("UTC").strftime("%Y%m%d%H%M")        # cache-busting: browsers always load today's files
    idx = os.path.join(a.public, "index.html")
    html = open(idx, encoding="utf-8").read()
    with open(idx, "w", encoding="utf-8") as f:
        site = (a.site_url.rstrip("/") + "/") if a.site_url else ""          # share cards need full URLs
        f.write(html.replace("__BUILD__", build).replace("__SITE_URL__", site))
    sess = requests.Session(); sess.headers["User-Agent"] = "tc3d-site/1.0"

    # previous site data (for the archive and as a fallback if a render fails)
    prev = {}; prev_hero = None
    if a.site_url:
        try:
            r = sess.get(a.site_url.rstrip("/") + "/data/storms.json", timeout=30)
            if r.ok:
                pj = r.json(); prev = {s["key"]: s for s in pj.get("storms", [])}; prev_hero = pj.get("hero")
        except Exception as e:
            print("no previous site data:", e)

    def carry(s):
        """Copy an existing video + poster (and diagnostics, if any) from the live site into public/."""
        ok = True
        for fld in ("diag", "impact", "verify", "cube", "forecast", "context"):   # small per-storm data files (the last forecast too)
            if not s.get(fld): continue
            try:
                r = sess.get(a.site_url.rstrip("/") + "/" + s[fld], timeout=60)
                if r.ok:
                    os.makedirs(os.path.dirname(os.path.join(a.public, s[fld])), exist_ok=True)
                    open(os.path.join(a.public, s[fld]), "wb").write(r.content)
                else:
                    s.pop(fld, None)
            except Exception:
                s.pop(fld, None)
        if not s.get("video"):                                         # archive entries with the 3D view only (no video)
            try:
                r = sess.get(a.site_url.rstrip("/") + f"/videos/{s['key']}.jpg", timeout=60)
                if r.ok: open(os.path.join(a.public, "videos", f"{s['key']}.jpg"), "wb").write(r.content)
                else: s.pop("poster", None)
            except Exception:
                s.pop("poster", None)
            return bool(s.get("cube"))
        for ext in ("mp4", "jpg"):
            dst = os.path.join(a.public, "videos", f"{s['key']}.{ext}")
            try:
                r = sess.get(a.site_url.rstrip("/") + f"/videos/{s['key']}.{ext}", timeout=120)
                if r.ok: open(dst, "wb").write(r.content)
                else: ok = False
            except Exception:
                ok = False
        return ok

    active, ended, latest = S.find_storms(include_invests=a.include_invests)
    print(f"latest TCVitals cycle: {latest}")
    print(f"  active storms: {[s['key'] for s in active]}")
    print(f"  ended in the last 8 days: {[s['key'] for s in ended]}")
    try:                                                     # kept GFS steps: only for storms still active or recently ended
        live = {s["key"] for s in active + ended}
        for k in (os.listdir(GFS_KEEP) if os.path.isdir(GFS_KEEP) else []):
            if k not in live: shutil.rmtree(os.path.join(GFS_KEEP, k), ignore_errors=True); print(f"  dropped kept GFS steps for {k}")
    except Exception:
        traceback.print_exc()
    active = sorted(active, key=lambda s: -s["vmax_kt"])[:a.max_storms]
    try: GUIDE = F.fetch_guidance(latest)                                  # GEFS + GFS forecast tracks
    except Exception: traceback.print_exc(); GUIDE = None
    try:
        IB = C.load(os.path.expanduser(os.environ.get("TC_IBTRACS", "~/.cache/tc-ibtracs"))); IBS = C.storm_summaries(IB)
    except Exception:
        traceback.print_exc(); IB = IBS = None
    RI = None
    try:
        rp = os.path.join(os.path.expanduser(os.environ.get("TC_IBTRACS", "~/.cache/tc-ibtracs")), "ri_model.json")
        if os.path.exists(rp) and time.time() - os.path.getmtime(rp) < 6 * 86400: RI = json.load(open(rp))
        elif IB is not None and "dland" in IB: RI = C.ri_train(IB); json.dump(RI, open(rp, "w")); print(f"RI model trained: n={RI['n']}, AUC {RI['auc']}")
    except Exception:
        traceback.print_exc()
    DLAND = None
    try:
        if EXP is not None:
            from scipy import ndimage
            DLAND = (ndimage.distance_transform_edt(np.asarray(EXP["cid"]) < 0) * 11.1).astype("float32")   # km to the nearest land, 0.1 degree
    except Exception:
        traceback.print_exc()
    VERIFY = []
    def add_context(e):
        """Past storms that passed near this one (IBTrACS): around its latest position while active, around
        the place it was strongest once it has ended. Cheap, so archived storms get it too."""
        if IB is None or not e.get("track"): return
        try:
            tr = pd.DataFrame(e["track"], columns=["time", "lat", "lon", "kt"])
            row = tr.iloc[-1] if e.get("status") == "active" else tr.loc[tr.kt.astype(float).idxmax()]
            cx = C.context_for(dict(lat=float(row.lat), lon=float(row.lon), last_seen=str(row.time).replace("Z", ""), peak_kt=e.get("peak_kt")), IB, IBS)
            if cx: e["context"] = write_json("context", e["key"], cx); print(f"  history for {e['key']}: {cx['n']} past storms passed nearby")
        except Exception:
            traceback.print_exc()
    def write_json(sub, key, obj):
        path = f"data/{sub}/{key}.json"; os.makedirs(os.path.join(a.public, "data", sub), exist_ok=True)
        json.dump(obj, open(os.path.join(a.public, path), "w"), separators=(",", ":"), default=lambda o: o.item() if hasattr(o, "item") else str(o))
        return path

    def entry(st, info, desc, status):
        return dict(key=st["key"], sid=st["sid"], year=st["year"], name=st["name"], label=st["label"],
                    category=st["category"], basin=st["basin"], basin_name=st["basin_name"], centre=st["centre"],
                    status=status, lat=st["lat"], lon=st["lon"], vmax_kt=st["vmax_kt"], pmin=st["pmin"],
                    peak_kt=st["peak_kt"], ri=_ri_any(st["track"]), invest=st.get("invest", False), genesis=st.get("genesis"),
                    first_seen=st["first_seen"].strftime("%Y-%m-%dT%H:%MZ"),
                    last_seen=st["last_seen"].strftime("%Y-%m-%dT%H:%MZ"),
                    track=_json_track(st["track"]), video=f"videos/{st['key']}.mp4", poster=f"videos/{st['key']}.jpg",
                    rendered=pd.Timestamp.now("UTC").strftime("%Y-%m-%dT%H:%MZ"),
                    story=desc.get("story", []), motion=desc.get("motion"), dv24=desc.get("dv24"),
                    trend=desc.get("trend"), env=desc.get("env"),
                    video_fps=round(1000.0 / R.CFG["frame_ms"], 4), video_fph=R.CFG["frames_per_hour"],
                    **({"diag": f"data/storms/{st['key']}.json"} if os.path.exists(os.path.join(a.public, "data", "storms", f"{st['key']}.json")) else {}),
                    **info)

    def make(st, status, hero=False, no_video=False):
        """Render (or, if that fails, copy yesterday's video) and describe one storm."""
        ended_ = status == "archived"
        print(f"\n=== {st['key']}  {st['label']} {st['name']}  {st['vmax_kt']} kt  ({status}) ===")
        t0 = time.time(); info = {}
        try:
            info = render_storm(st, latest, a.work, a.public, a.max_days, hero=hero, no_video=no_video); ok = True
            if no_video and not info.get("cube"): print("  no 3D view could be made"); return None
        except Exception:
            traceback.print_exc(); ok = st["key"] in prev and carry(prev[st["key"]])
        if not ok:
            print("  skipped (no video)"); return None
        try:
            desc = N.describe(st, R.LAST_DIAG if info else None, N.geography(), ended=ended_)
        except Exception:
            traceback.print_exc(); desc = {}
        if st.get("genesis") and desc.get("story"):                   # say where the record starts
            desc["story"][0] = desc["story"][0].replace("was first tracked", f"was first tracked as Invest {st['genesis']}", 1)
        if not info and st["key"] in prev:                         # render failed: keep yesterday's structure text
            old = prev[st["key"]].get("story", [])
            if len(old) > 1 and len(desc.get("story", [])) == 1: desc["story"].append(old[1])
            for k in ("window_start", "window_end", "cube"):
                if prev[st["key"]].get(k) and (k != "cube" or os.path.exists(os.path.join(a.public, prev[st["key"]][k]))): info[k] = prev[st["key"]][k]
        imp_fields = {}; rain = info.pop("_rain", None) if info else None
        if EXP is not None:
            try:
                imp = I.compute(st["track"], EXP, south=float(st["track"].lat.mean()) < 0, rain=rain, topo_fn=TOPO.get)
                if imp:
                    path = f"data/impact/{st['key']}.json"
                    os.makedirs(os.path.join(a.public, "data", "impact"), exist_ok=True)
                    json.dump(imp, open(os.path.join(a.public, path), "w"), separators=(",", ":"))
                    sm = imp["summary"]
                    imp_fields = dict(impact=path, impact_v=I.VERSION, impact_summary=dict(pop34=sm["pop34"], pop64=sm["pop64"],
                                      top=imp["countries"][0]["name"] if imp["countries"] else None,
                                      rain_max24_mm=sm.get("rain_max24_mm"), pop_rain_xheavy=sm.get("pop_rain_xheavy"), pop_surge_high=sm.get("pop_surge_high")))
                    line = I.headline(imp)
                    if line and desc.get("story"): desc["story"][0] = desc["story"][0] + " " + line
                    print(f"  impact: {sm['pop34']:,} people in winds of 34 kt or more")
            except Exception:
                traceback.print_exc()
        elif st["key"] in prev and prev[st["key"]].get("impact"):         # keep yesterday's impact layer if today's failed
            imp_fields = dict(impact=prev[st["key"]]["impact"], impact_summary=prev[st["key"]].get("impact_summary"), impact_v=prev[st["key"]].get("impact_v", 0))
        print(f"  done in {(time.time() - t0) / 60:.1f} min")
        e = entry(st, info, desc, status); e.update(imp_fields)
        if no_video:
            e["video"] = None; e.pop("video_fps", None); e.pop("video_fph", None)
            if not os.path.exists(os.path.join(a.public, "videos", f"{st['key']}.jpg")): e["poster"] = None
        if status == "active":
            try:
                fc = F.for_storm(GUIDE, st["sid"])
                if fc:
                    e["forecast"] = write_json("forecast", st["key"], fc); e["forecast_cycle"] = fc["cycle"]
                    print(f"  forecast: {fc['n_members']} ensemble members, cycle {fc['cycle']}")
                vprev = None
                if a.site_url:
                    try:
                        r = sess.get(f"{a.site_url.rstrip('/')}/data/verify/{st['key']}.json", timeout=30); vprev = r.json() if r.ok else None
                    except Exception:
                        vprev = None
                vv = V.update(vprev, fc, e["track"]); e["verify"] = write_json("verify", st["key"], vv); VERIFY.append(vv)
            except Exception:
                traceback.print_exc()
            try:
                tr = st["track"]; kt = tr.vmax_ms.values * 1.943844; tt = tr.time.values
                k12 = np.interp((tt[-1] - np.timedelta64(12, "h")).astype("int64"), tt.astype("int64"), kt) if len(tt) > 1 else kt[-1]
                sp = 0.0
                if len(tt) > 1:
                    j = max(0, len(tt) - 2); h = (tt[-1] - tt[j]) / np.timedelta64(1, "h")
                    sp = float(C._km(tr.lat.values[j], tr.lon.values[j], tr.lat.values[-1], tr.lon.values[-1]) / h) if h else 0.0
                dl = None
                if DLAND is not None:
                    dl = float(DLAND[int(np.clip((90 - st["lat"]) / 0.1, 0, 1799)), int(((st["lon"] + 180) % 360) / 0.1) % 3600])
                g = C.ri_guidance(RI, float(kt[-1]), float(kt[-1] - k12), st["lat"], sp, dl, st["sid"][-1])
                if g: e["ri_guidance"] = g
            except Exception:
                traceback.print_exc()
        if "context" not in e: add_context(e)
        return e

    out = []
    for n, st in enumerate(active):
        e = make(st, "active")
        if e: out.append(e)
    hero = None

    # archive 1: storms that ended in the last 8 days (from TCVitals history, so this works on a new site)
    done = {s["key"] for s in out}
    new_renders = 0
    for st in sorted(ended, key=lambda s: s["last_seen"], reverse=True):
        if st["key"] in done: continue
        old = prev.get(st["key"])
        if old and old.get("status") == "archived" and carry(old):    # already archived earlier: just copy it
            out.append(old); done.add(st["key"]); continue
        if old and old.get("status") == "active" and carry(old):      # ended since yesterday: keep its last video,
            try:                                                      # but rewrite the text in the past tense
                env = old.get("env") or {}
                diag = env if "shear_now" in env and "tilt_now" in env else None
                d = N.describe(st, diag, N.geography(), ended=True)
                if d.get("story"): old["story"] = d["story"]
            except Exception:
                traceback.print_exc()
            old.update(status="archived", motion=None, trend=None, dv24=None, label=st["label"])
            out.append(old); done.add(st["key"]); continue
        if new_renders >= a.max_new_archive: continue
        e = make(st, "archived"); new_renders += 1                    # never on the site: render it now
        if e: out.append(e); done.add(st["key"])

    # impact layer for archived storms that do not have one yet (e.g. archived before the impact feature)
    filled = [0]
    def backfill(e):
        if EXP is None or not e.get("track") or filled[0] >= a.max_backfill: return
        if e.get("impact") and e.get("impact_v", 0) >= I.VERSION: return         # up to date (small islands, storm surge)
        try:
            tr = pd.DataFrame(e["track"], columns=["time", "lat", "lon", "kt"])
            tr["time"] = pd.to_datetime(tr.time.str.replace("Z", "", regex=False)); tr["vmax_ms"] = tr.kt / 1.943844
            imp = I.compute(tr, EXP, south=float(tr.lat.mean()) < 0, topo_fn=TOPO.get)
            if not imp: return
            path = f"data/impact/{e['key']}.json"
            try:                                                      # keep the rainfall layer of the earlier version
                old = json.load(open(os.path.join(a.public, path))) if os.path.exists(os.path.join(a.public, path)) else {}
                if old.get("rain") and not imp.get("rain"):
                    imp["rain"], imp["rain_series"] = old["rain"], old.get("rain_series", {})
                    imp["summary"].update({k: v for k, v in old.get("summary", {}).items() if k.startswith(("rain_", "pop_rain"))})
            except Exception:
                pass
            os.makedirs(os.path.join(a.public, "data", "impact"), exist_ok=True)
            json.dump(imp, open(os.path.join(a.public, path), "w"), separators=(",", ":"))
            sm = imp["summary"]; e["impact"] = path; e["impact_v"] = I.VERSION
            old = e.get("impact_summary") or {}
            e["impact_summary"] = dict(pop34=sm["pop34"], pop64=sm["pop64"], top=imp["countries"][0]["name"] if imp["countries"] else None,
                                       rain_max24_mm=old.get("rain_max24_mm"), pop_rain_xheavy=old.get("pop_rain_xheavy"), pop_surge_high=sm.get("pop_surge_high"))
            filled[0] += 1; print(f"  impact added to archived {e['key']}: {sm['pop34']:,} people in winds of 34 kt or more")
        except Exception:
            traceback.print_exc()
    for e in out:
        if e.get("status") == "archived":
            backfill(e)
            if not e.get("context"): add_context(e)

    # archive 2: older storms kept from the previous site
    is_invest = lambda s: s.get("invest") or (str(s.get("sid", "00"))[:2].isdigit() and int(str(s["sid"])[:2]) >= 90)
    arch = sorted([s for k, s in prev.items() if k not in done and not is_invest(s)], key=lambda s: s.get("last_seen", ""), reverse=True)
    n_arch = sum(s["status"] == "archived" for s in out)
    yr_now = pd.Timestamp.now("UTC").year                                # every storm of this year and last year is kept;
    recent = [s for s in arch if int(s.get("year") or 0) >= yr_now - 1]  # older seasons up to --archive-max storms
    older = [s for s in arch if int(s.get("year") or 0) < yr_now - 1]
    for s in recent + older[:max(0, a.archive_max - n_arch - len(recent))]:
        if carry(s):
            s["status"] = "archived"; backfill(s)
            if not s.get("context"): add_context(s)
            out.append(s)

    # archive 3: complete the season(s) — storms that were never on the site, with the 3D view and no video
    years = [] if a.backfill_years == "none" else ([yr_now - 1, yr_now] if a.backfill_years == "auto" else [int(y) for y in a.backfill_years.split(",") if y.strip()])
    if years and a.backfill_minutes > 0 and a.backfill_max > 0 and latest is not None:
        t_bf = time.time(); season = []
        cache = os.path.expanduser(os.environ.get("TC_TCVITALS", os.path.join(ROOT, ".cache", "tcvitals")))
        for y in years:
            t0_, t1_ = pd.Timestamp(f"{y}-01-01"), min(pd.Timestamp(f"{y + 1}-01-01"), latest)
            if t1_ <= t0_: continue
            try:
                _, ended_y, _ = S.find_storms(lookback_days=(t1_ - t0_).days + 1, now=t1_, sess=sess, cache=cache)
                season += [st for st in ended_y if st["year"] == y and not st.get("invest")]
            except Exception:
                traceback.print_exc()
        have = {s["key"] for s in out}
        fpath = os.path.join(cache, "backfill_failed.json")             # storms that could not be made twice are skipped
        try: failed = json.load(open(fpath))
        except Exception: failed = {}
        todo = sorted([st for st in season if st["key"] not in have and failed.get(st["key"], 0) < 2], key=lambda st: (-st["peak_kt"], st["key"]))
        print(f"\narchive backfill: {len(season)} storms in {years}, {len(todo)} not on the site yet "
              f"(listing took {(time.time() - t_bf) / 60:.1f} min)")
        n_bf = 0
        for st in todo:
            if n_bf >= a.backfill_max or (time.time() - t_bf) / 60 > a.backfill_minutes: break
            e = make(st, "archived", no_video=True); n_bf += 1
            if e: out.append(e)
            else: failed[st["key"]] = failed.get(st["key"], 0) + 1
        try: os.makedirs(cache, exist_ok=True); json.dump(failed, open(fpath, "w"))
        except Exception: pass
        if todo: print(f"archive backfill: {n_bf} added this run, {len(todo) - n_bf} still to do")

    if False:                                              # opening film retired (the Earth is the opening now)
        try:
            ok = True
            for ext in ("mp4", "jpg"):
                r = sess.get(a.site_url.rstrip("/") + f"/videos/hero.{ext}", timeout=120)
                if r.ok: open(os.path.join(a.public, "videos", f"hero.{ext}"), "wb").write(r.content)
                else: ok = False
            if ok: hero = prev_hero
        except Exception:
            pass
    try: X.write_downloads(out, a.public)
    except Exception: traceback.print_exc()
    try: X.write_feed(out, a.public, a.site_url or "")
    except Exception: traceback.print_exc()
    extra = {}
    for k, fn in (("climate", X.climate_state), ("satellite", X.satellite_layers), ("season", lambda: C.season_vs_normal(IB))):
        try: extra[k] = fn()
        except Exception: traceback.print_exc()
    if VERIFY: extra["verification"] = V.season(VERIFY)
    if RI: extra["ri_model"] = {k: RI[k] for k in ("n", "auc", "base_rate", "note")}
    json.dump(extra, open(os.path.join(a.public, "data", "climo.json"), "w"), default=lambda o: o.item() if hasattr(o, "item") else str(o))
    json.dump(dict(hero=hero, generated=pd.Timestamp.now("UTC").strftime("%Y-%m-%dT%H:%MZ"),
                   latest_cycle=str(latest) if latest is not None else None, storms=out),
              open(os.path.join(a.public, "data", "storms.json"), "w"), indent=1)
    shutil.rmtree(a.work, ignore_errors=True)
    n_act = sum(s["status"] == "active" for s in out)
    size = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(a.public) for f in fs) / 1e6
    print(f"\nsite ready: {n_act} active, {len(out) - n_act} archived, {size:.0f} MB in {a.public}")


if __name__ == "__main__":
    main()
    # Everything is written. Exit straight away: letting Python unload the compiled GRIB / netCDF /
    # PROJ libraries at shutdown can abort with "double free or corruption" (exit 134).
    sys.stdout.flush(); sys.stderr.flush()
    os._exit(0)
