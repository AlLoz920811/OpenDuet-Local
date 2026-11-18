"""Plot a saved, validated OpenDuet AlphaEarth area response; no provider calls.

Usage: python scripts/plot-earth-change-map.py output/earth-zenea/analysis-2023-2024.json
Requires matplotlib. Coordinates are the native EPSG:32614 grid, without interpolation.
"""
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import Normalize
from matplotlib.path import Path as MplPath
from matplotlib.patches import PathPatch, Polygon

source = Path(sys.argv[1]).resolve()
data = json.loads(source.read_text(encoding="utf-8-sig"))
assert data["kind"] == "alphaearth-area-map-v1"
boundary = data["boundary"]
a, b, c, d, e, f = data["grid"]["transform"]
stats = data["statistics"]
values = [1 - cell["similarity"] for cell in data["cells"] if cell["similarity"] is not None]
assert values, "Cannot plot a measured color range without observations"
lo, hi = min(values), max(values)
norm = Normalize(lo, max(lo + 1e-6, hi))
cmap = plt.get_cmap("Blues")

plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10})
fig = plt.figure(figsize=(8.2, 9.6), facecolor="#ffffff")
fig.text(.08, .940, f"Jardín Zenea: diferencias {data['fromYear']}–{data['toYear']}", fontsize=21, weight="bold", color="#172033")
fig.text(.08, .905, "Querétaro · AlphaEarth Foundations · cuadrícula nativa de 10 m", color="#526071")
ax = fig.add_axes([.08, .265, .73, .60], facecolor="#f7f8fa")
ax.set_aspect("equal")
clip = PathPatch(MplPath(boundary), transform=ax.transData)
for cell in data["cells"]:
    x, y = cell["x"], cell["y"]
    corners = [(a*u+b*v+c, d*u+e*v+f) for u,v in [(x,y),(x+1,y),(x+1,y+1),(x,y+1)]]
    color = "#d1d5db" if cell["similarity"] is None else cmap(norm(1-cell["similarity"]))
    patch = Polygon(corners, facecolor=color, edgecolor="white", linewidth=.6)
    patch.set_clip_path(clip)
    ax.add_patch(patch)
ax.add_patch(Polygon(boundary, facecolor="none", edgecolor="#172033", linewidth=1.2))
west, east = min(p[0] for p in boundary), max(p[0] for p in boundary)
south, north = min(p[1] for p in boundary), max(p[1] for p in boundary)
ax.set_xlim(west-13, east+13)
ax.set_ylim(south-14, north+10)
ax.set_xticks([])
ax.set_yticks([])
for spine in ax.spines.values():
    spine.set_color("#e2e5e9")
ax.annotate("N", xy=(east+6,north-15), xytext=(east+6,north-1), ha="center", va="bottom",
            fontsize=12, weight="bold", arrowprops={"arrowstyle":"<-", "color":"#172033", "lw":1.5})
ax.plot([west,west+20], [south-8,south-8], color="#172033", lw=2)
ax.plot([west,west], [south-9,south-7], color="#172033", lw=1.2)
ax.plot([west+20,west+20], [south-9,south-7], color="#172033", lw=1.2)
ax.text(west+10,south-6,"20 m",ha="center",fontsize=9)
cbax = fig.add_axes([.84, .36, .027, .40])
cb = fig.colorbar(plt.cm.ScalarMappable(norm=norm,cmap=cmap), cax=cbax)
cb.set_ticks([lo,(lo+hi)/2,hi])
cb.ax.set_yticklabels([f"{v:.4f}" for v in [lo,(lo+hi)/2,hi]])
cb.set_label("Distancia coseno = 1 − similitud", labelpad=12)
coverage = stats['validAreaM2']/stats['areaM2']*100
fig.text(.08,.223,f"{stats['areaM2']:,.0f} m² · {stats['validCells']} celdas · cobertura {coverage:.0f} %",fontsize=12,weight="bold",color="#172033")
fig.text(.08,.195,f"Similitud media ponderada por área: {stats['meanSimilarity']:.6f}",color="#172033")
fig.text(.08,.153,"Escala ajustada al rango observado; azul oscuro indica mayor diferencia relativa.\nNo representa porcentaje de terreno cambiado ni identifica causas o riesgos.",fontsize=9,color="#526071",linespacing=1.6)
fig.text(.08,.100,"Perímetro aproximado: © OpenStreetMap contributors, relación 3236577.\nIncluye jardines interiores. Los píxeles de borde pueden mezclar jardín y calles.",fontsize=8.5,color="#526071",linespacing=1.6)
fig.text(.08,.049,f"Datos: Google Earth Engine / AlphaEarth Foundations · EPSG:32614 (norte de cuadrícula)\nConsulta UTC: {data['queriedAt']}",fontsize=8,color="#526071",linespacing=1.6)
stem = source.parent / f"zenea-diferencias-{data['fromYear']}-{data['toYear']}"
provenance = json.dumps({"origin":"Scientific plot generated with matplotlib from actual Google Earth Engine data, no AI image generation", "input":source.name,"source":data["source"],"boundarySource":data["boundarySource"],"queriedAt":data["queriedAt"],"scale":"observed cosine distance range; no interpolation"},ensure_ascii=False)
fig.savefig(stem.with_suffix(".png"),dpi=180,metadata={"Title":"Jardín Zenea 2023–2024", "Description":provenance,"Origin":provenance})
fig.savefig(stem.with_suffix(".svg"),metadata={"Title":"Jardín Zenea 2023–2024","Description":provenance})
plt.close(fig)
print(json.dumps({"png":str(stem.with_suffix('.png')),"areaM2":stats['areaM2'],"cells":stats['validCells'],"meanSimilarity":stats['meanSimilarity'],"distanceRange":[lo,hi]},ensure_ascii=False))
