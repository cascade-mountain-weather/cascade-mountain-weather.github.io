"""One-time terrain background for the Instagram snow maps (scripts/instagram_slides.py). Static; rerun only to change the box.

    python scripts/build_instagram_basemap.py      # writes data/instagram/basemap.png (about a minute, needs rasterio)

Shaded relief from USGS 3DEP 1/3 arc-second tiles (public domain, the source scripts/corn_class_raster.py uses), read at
low resolution from their overviews. Water and state lines come from Natural Earth through cartopy's cache.
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cartopy.io.shapereader as shp
import numpy as np
import rasterio
from PIL import Image, ImageDraw
from rasterio.env import Env
from scipy.ndimage import gaussian_filter, zoom

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "instagram" / "basemap.png"
BASE = "/vsicurl/https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/{t}/USGS_13_{t}.tif"
BOX = (-124.9, 45.05, -119.6, 49.05)   # west, south, east, north: keep in step with instagram_slides.py
W, H = 1080, 1196
PER = 300                              # cells per degree read from each tile
WATER, LINE = (158, 190, 212), (70, 78, 92)


def tile(args):
    lat, lon = args                    # north edge, west edge (positive degrees west)
    try:
        with rasterio.open(BASE.format(t=f"n{lat}w{lon:03d}")) as d:
            z = d.read(1, out_shape=(PER, PER), masked=True).filled(0)
            return args, np.where(z < -100, 0, z)
    except rasterio.errors.RasterioIOError:
        return args, None              # open ocean or Canada: no tile


def main():
    w0, n0, w1, s1 = 125, 50, 119, 45
    dem = np.zeros(((n0 - s1) * PER, (w0 - w1) * PER), dtype=float)
    jobs = [(lat, lon) for lat in range(s1 + 1, n0 + 1) for lon in range(w1 + 1, w0 + 1)]
    with Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3"), ThreadPoolExecutor(6) as ex:
        for (lat, lon), z in ex.map(tile, jobs):
            print(f"n{lat}w{lon}", "ok" if z is not None else "no tile")
            if z is not None:
                r, c = (n0 - lat) * PER, (w0 - lon) * PER
                dem[r:r + PER, c:c + PER] = z
    r0, r1 = round((n0 - BOX[3]) * PER), round((n0 - BOX[1]) * PER)
    c0, c1 = round((BOX[0] + w0) * PER), round((BOX[2] + w0) * PER)
    z = dem[r0:r1, c0:c1]
    z = gaussian_filter(zoom(z, (H / z.shape[0], W / z.shape[1]), order=1), 1.2)

    gy, gx = np.gradient(z)
    shade = np.clip(0.5 + (gx + gy) / 260, 0, 1)                       # light from the northwest
    stops = [0, 250, 700, 1200, 1700, 2400]                            # meters: green lowlands, tan slopes, snow up high
    tint = np.array([(196, 208, 178), (188, 201, 166), (206, 203, 176), (222, 219, 206), (243, 244, 245), (255, 255, 255)])
    color = np.stack([np.interp(z, stops, tint[:, k]) for k in range(3)], -1)
    img = Image.fromarray(np.clip(color * (0.70 + 0.60 * shade[..., None]), 0, 255).astype(np.uint8))

    def px(ring):
        return [((x - BOX[0]) / (BOX[2] - BOX[0]) * W, (BOX[3] - y) / (BOX[3] - BOX[1]) * H) for x, y in ring]

    land = Image.new("L", (W * 2, H * 2), 0)
    draw, lines = ImageDraw.Draw(land), []
    path = shp.natural_earth(resolution="10m", category="cultural", name="admin_1_states_provinces_lakes")
    for rec in shp.Reader(path).records():
        if rec.attributes["name"] not in ("Washington", "Oregon", "Idaho", "British Columbia"):
            continue
        for p in getattr(rec.geometry, "geoms", [rec.geometry]):
            pts = px(p.exterior.coords)
            draw.polygon([(x * 2, y * 2) for x, y in pts], fill=255)
            if rec.attributes["name"] == "Washington":
                lines.append(pts)
    # Canada has no complete tiles: draw it flat, so half of Vancouver Island is not shaded and half bare
    flat = Image.new("L", (W, H), 0)
    ImageDraw.Draw(flat).rectangle([0, 0, W, px([(0, 49.0)])[0][1]], fill=255)
    ImageDraw.Draw(flat).polygon(px([(-125, 49), (-123.2, 49), (-123.2, 48.35), (-124, 48.35), (-125, 48.55)]), fill=255)
    img.paste((205, 210, 200), mask=flat)
    land = land.resize((W, H), Image.LANCZOS)
    out = Image.composite(img, Image.new("RGB", (W, H), WATER), land)
    over = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    for pts in lines:
        ImageDraw.Draw(over).line(pts, fill=LINE + (150,), width=3)
    out = Image.alpha_composite(out.convert("RGBA"), over).convert("RGB")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    out.save(OUT, optimize=True)
    print("wrote", OUT, OUT.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
