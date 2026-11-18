import {
  IconDownload,
  IconFocusCentered,
  IconMinus,
  IconPlus,
} from "@tabler/icons-react";
import {
  type EarthChangeMap as MapData,
  type XY,
  cellRing,
  earthMapGeoJson,
} from "@openbot/shared/earth-change-map";
import { useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";

const number = (value: number, digits = 4) =>
  new Intl.NumberFormat("es-MX", { maximumFractionDigits: digits }).format(
    value,
  );
const path = (points: readonly XY[]) =>
  points.map((p, i) => `${i ? "L" : "M"}${p[0]},${p[1]}`).join(" ") + " Z";
const palette = ["#f7fbff", "#c6dbef", "#6baed6", "#2171b5", "#08306b"];
export function differenceColor(
  value: number,
  min: number,
  max: number,
): string {
  const t =
    Math.min(1, Math.max(0, (value - min) / (max - min || 1))) *
    (palette.length - 1);
  const index = Math.min(palette.length - 2, Math.floor(t));
  const f = t - index;
  const rgb = (hex: string) =>
    [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const a = rgb(palette[index]!),
    b = rgb(palette[index + 1]!);
  return `rgb(${a.map((v, i) => Math.round(v + (b[i]! - v) * f)).join(",")})`;
}
function download(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function EarthChangeMap({ data }: { data: MapData }) {
  const uid = useId().replaceAll(":", "");
  const svg = useRef<SVGSVGElement>(null);
  const [selected, setSelected] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [scale, setScale] = useState("fixed");
  const [lines, setLines] = useState(true);
  const drag = useRef<{ start: XY; origin: XY; moved: boolean } | null>(null);
  const bounds = useMemo(
    () => ({
      minX: Math.min(...data.boundary.map((p) => p[0])),
      maxX: Math.max(...data.boundary.map((p) => p[0])),
      minY: Math.min(...data.boundary.map((p) => p[1])),
      maxY: Math.max(...data.boundary.map((p) => p[1])),
    }),
    [data],
  );
  const width = bounds.maxX - bounds.minX + 40,
    height = bounds.maxY - bounds.minY + 70;
  const mapHeight = height - 35;
  const screen = (p: XY): XY => [
    p[0] - bounds.minX + 20,
    bounds.maxY - p[1] + 20,
  ];
  const outline = data.boundary.map(screen);
  const differences = data.cells.flatMap((c) =>
    c.similarity === null ? [] : [1 - c.similarity],
  );
  const minimum =
    scale === "observed" && differences.length ? Math.min(...differences) : 0;
  const maximum =
    scale === "observed" && differences.length
      ? Math.max(minimum + 0.000001, ...differences)
      : 0.1;
  const index = hover ?? selected;
  const cell = data.cells[index] ?? data.cells[0]!;
  const date = new Intl.DateTimeFormat("es-MX", {
    timeZone: "America/Mexico_City",
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(new Date(data.queriedAt));
  const coverage = (data.statistics.validAreaM2 / data.statistics.areaM2) * 100;
  const localPoint = (event: PointerEvent<SVGSVGElement>): XY => {
    const matrix = event.currentTarget.getScreenCTM();
    const point = matrix
      ? new DOMPoint(event.clientX, event.clientY).matrixTransform(
          matrix.inverse(),
        )
      : { x: 0, y: 0 };
    return [point.x, point.y];
  };
  const exportSvg = () => {
    if (!svg.current) return;
    const copy = svg.current.cloneNode(true) as SVGSVGElement;
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    copy.setAttribute("width", String(Math.round(width * 6)));
    copy.setAttribute("height", String(Math.round(height * 6)));
    copy.removeAttribute("class");
    copy.removeAttribute("style");
    download(
      `zenea-${data.fromYear}-${data.toYear}.svg`,
      "image/svg+xml",
      new XMLSerializer().serializeToString(copy),
    );
  };

  return (
    <section
      className="min-w-0 space-y-3"
      data-slot="earth-change-map"
      aria-label="Mapa AlphaEarth del Jardín Zenea"
    >
      <div className="space-y-1">
        <h3 className="font-semibold text-base text-foreground">
          Diferencias en el Jardín Zenea
        </h3>
        <p className="text-muted-foreground text-sm">
          {data.fromYear} → {data.toYear} · resolución nominal de 10 m
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1" role="group" aria-label="Zoom del mapa">
          <Button
            aria-label="Acercar mapa"
            title="Acercar"
            size="sm"
            variant="outline"
            className="min-h-11"
            disabled={zoom >= 4}
            onClick={() => setZoom((z) => Math.min(4, z + 0.5))}
          >
            <IconPlus className="size-4" />
          </Button>
          <Button
            aria-label="Alejar mapa"
            title="Alejar"
            size="sm"
            variant="outline"
            className="min-h-11"
            disabled={zoom <= 1}
            onClick={() => {
              setZoom((z) => Math.max(1, z - 0.5));
              setPan({ x: 0, y: 0 });
            }}
          >
            <IconMinus className="size-4" />
          </Button>
          <Button
            aria-label="Restablecer vista del mapa"
            title="Restablecer vista"
            size="sm"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
              drag.current = null;
            }}
          >
            <IconFocusCentered className="size-4" />
          </Button>
        </div>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Escala
          <select
            aria-label="Escala de diferencias"
            className="min-h-11 max-w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
            value={scale}
            onChange={(e) => setScale(e.target.value)}
          >
            <option value="fixed">Fija: 0 a 0.10</option>
            <option value="observed">Rango de este mapa</option>
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={lines}
            onChange={(e) => setLines(e.target.checked)}
          />
          Cuadrícula
        </label>
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-[#f7f8fa]">
        <svg
          ref={svg}
          viewBox={`0 0 ${width} ${height}`}
          className="block h-96 w-full focus-visible:outline-2 focus-visible:outline-ring sm:h-[28rem]"
          role="img"
          tabIndex={zoom > 1 ? 0 : undefined}
          aria-labelledby={`${uid}-title ${uid}-description`}
          fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
          onKeyDown={(event) => {
            if (zoom <= 1) return;
            const offset = {
              ArrowLeft: [10, 0],
              ArrowRight: [-10, 0],
              ArrowUp: [0, 10],
              ArrowDown: [0, -10],
            }[event.key];
            if (!offset) return;
            event.preventDefault();
            setPan((p) => ({
              x: Math.max(
                (-width * zoom) / 2,
                Math.min((width * zoom) / 2, p.x + offset[0]!),
              ),
              y: Math.max(
                (-mapHeight * zoom) / 2,
                Math.min((mapHeight * zoom) / 2, p.y + offset[1]!),
              ),
            }));
          }}
          onPointerDown={(event) => {
            drag.current = null;
            if (zoom <= 1) return;
            drag.current = {
              start: localPoint(event),
              origin: [pan.x, pan.y],
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (
              !drag.current ||
              !event.currentTarget.hasPointerCapture(event.pointerId)
            )
              return;
            const p = localPoint(event);
            const dx = p[0] - drag.current.start[0],
              dy = p[1] - drag.current.start[1];
            if (Math.hypot(dx, dy) > 1) drag.current.moved = true;
            setPan({
              x: Math.max(
                (-width * zoom) / 2,
                Math.min((width * zoom) / 2, drag.current.origin[0] + dx),
              ),
              y: Math.max(
                (-mapHeight * zoom) / 2,
                Math.min((mapHeight * zoom) / 2, drag.current.origin[1] + dy),
              ),
            });
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerLeave={() => setHover(null)}
          style={{
            touchAction: zoom > 1 ? "none" : "pan-y",
            cursor: zoom > 1 ? "grab" : "default",
          }}
        >
          <title id={`${uid}-title`}>
            Jardín Zenea: distancia coseno {data.fromYear} a {data.toYear}
          </title>
          <desc id={`${uid}-description`}>
            Celdas de 10 metros recortadas al perímetro del jardín. Azul más
            oscuro indica mayor distancia de características; gris indica falta
            de datos. Consulta cada celda con el selector debajo del mapa. Los
            colores no identifican causas.
          </desc>
          <metadata>
            {JSON.stringify({
              source: data.source,
              boundarySource: data.boundarySource,
              crs: data.grid.crs,
              fromYear: data.fromYear,
              toYear: data.toYear,
              queriedAt: data.queriedAt,
            })}
          </metadata>
          <defs>
            <clipPath id={`${uid}-park`}>
              <path d={path(outline)} />
            </clipPath>
            <clipPath id={`${uid}-viewport`}>
              <rect width={width} height={mapHeight} />
            </clipPath>
            <pattern
              id={`${uid}-missing`}
              width="3"
              height="3"
              patternUnits="userSpaceOnUse"
            >
              <rect width="3" height="3" fill="#e5e7eb" />
              <path d="M0 3L3 0" stroke="#9ca3af" strokeWidth="0.3" />
            </pattern>
            <linearGradient id={`${uid}-legend`}>
              {palette.map((color, i) => (
                <stop
                  key={color}
                  offset={`${(i / (palette.length - 1)) * 100}%`}
                  stopColor={color}
                />
              ))}
            </linearGradient>
          </defs>
          <rect width={width} height={height} fill="#f7f8fa" />
          <g clipPath={`url(#${uid}-viewport)`}>
            <g
              transform={`translate(${width / 2 + pan.x} ${mapHeight / 2 + pan.y}) scale(${zoom}) translate(${-width / 2} ${-mapHeight / 2})`}
            >
              <path d={path(outline)} fill="#e5e7eb" />
              <g clipPath={`url(#${uid}-park)`}>
                {data.cells.map((item, i) => (
                  <path
                    key={`${item.x},${item.y}`}
                    d={path(cellRing(data.grid, item.x, item.y).map(screen))}
                    fill={
                      item.similarity === null
                        ? `url(#${uid}-missing)`
                        : differenceColor(1 - item.similarity, minimum, maximum)
                    }
                    stroke={lines ? "#ffffff" : "none"}
                    strokeWidth="0.17"
                    onPointerEnter={(event) => {
                      if (event.buttons === 0) setHover(i);
                    }}
                    onClick={() => {
                      if (!drag.current?.moved) setSelected(i);
                    }}
                  >
                    <title>
                      Celda {i + 1}:{" "}
                      {item.similarity === null
                        ? "sin datos"
                        : `distancia ${number(1 - item.similarity, 6)}`}
                    </title>
                  </path>
                ))}
              </g>
              <path
                d={path(outline)}
                fill="none"
                stroke="#172033"
                strokeWidth="0.55"
              />
              <path
                d={path(cellRing(data.grid, cell.x, cell.y).map(screen))}
                clipPath={`url(#${uid}-park)`}
                fill="none"
                stroke="#7c3aed"
                strokeWidth="0.8"
                pointerEvents="none"
              />
            </g>
          </g>
          <g fill="#172033" fontSize="5.2">
            <path
              d={`M${width - 10} 18V7m-2 3 2-3 2 3`}
              fill="none"
              stroke="#172033"
              strokeWidth="0.5"
            />
            <text x={width - 10} y="5" textAnchor="middle">
              N
            </text>
            <path
              d={`M8 ${mapHeight - 7}v2h20v-2`}
              fill="none"
              stroke="#172033"
              strokeWidth="0.5"
            />
            <text x="18" y={mapHeight - 9} textAnchor="middle">
              {number(20 / zoom, 1)} m
            </text>
            <text x="8" y={mapHeight + 3}>
              Distancia coseno · 1 − similitud
            </text>
            <rect
              x="8"
              y={mapHeight + 6}
              width={width - 16}
              height="4"
              fill={`url(#${uid}-legend)`}
            />
            <text x="8" y={mapHeight + 15}>
              {number(minimum, 4)}
            </text>
            <text x={width - 8} y={mapHeight + 15} textAnchor="end">
              {scale === "fixed" ? "≥ " : ""}
              {number(maximum, 4)}
            </text>
            <text x="8" y={mapHeight + 23}>
              Menor diferencia
            </text>
            <text x={width - 8} y={mapHeight + 23} textAnchor="end">
              Mayor diferencia
            </text>
            <text x="8" y={mapHeight + 30} fontSize="3.9">
              AlphaEarth / Google · © OpenStreetMap contributors
            </text>
          </g>
        </svg>
      </div>
      <p className="text-muted-foreground text-xs">
        {scale === "observed"
          ? "Colores ajustados al rango observado en este mapa; no representan severidad."
          : "Escala fija de 0 a 0.10; los valores mayores comparten el azul más oscuro."}{" "}
        Al acercar, arrastra o enfoca el mapa y usa las flechas para
        desplazarte.
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm tabular-nums">
        <span>
          Superficie:{" "}
          <strong>{number(data.statistics.areaM2 / 10000, 3)} ha</strong>
        </span>
        <span>
          Cobertura de datos: <strong>{number(coverage, 1)} %</strong>
        </span>
        <span>
          Celdas con datos:{" "}
          <strong>
            {data.statistics.validCells}/{data.cells.length}
          </strong>
        </span>
        <span>
          Distancia media ponderada:{" "}
          <strong>
            {data.statistics.meanSimilarity === null
              ? "sin datos"
              : number(1 - data.statistics.meanSimilarity, 6)}
          </strong>
        </span>
      </div>
      {data.statistics.validCells === 0 && (
        <p role="status" className="text-sm">
          No hay observaciones válidas para comparar estos años. El gris no
          significa ausencia de diferencias.
        </p>
      )}
      {data.statistics.missingCells > 0 && data.statistics.validCells > 0 && (
        <p role="status" className="text-sm">
          {data.statistics.missingCells} celdas sin datos; no se incluyeron en
          el promedio.
        </p>
      )}
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Consultar celda
        <select
          aria-label="Consultar celda del mapa"
          value={selected}
          onChange={(e) => {
            setSelected(Number(e.target.value));
            setHover(null);
          }}
          className="min-h-11 max-w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
        >
          {data.cells.map((item, i) => (
            <option key={`${item.x},${item.y}`} value={i}>
              {i + 1} ·{" "}
              {item.similarity === null
                ? "sin datos"
                : `distancia ${number(1 - item.similarity, 6)}`}
            </option>
          ))}
        </select>
      </label>
      <p className="text-sm tabular-nums" aria-live="polite">
        Celda {index + 1}:{" "}
        {cell.similarity === null
          ? "sin datos"
          : `similitud ${number(cell.similarity, 6)} · distancia ${number(1 - cell.similarity, 6)}`}{" "}
        · {number(cell.areaM2, 1)} m² dentro del jardín.
        {cell.center && (
          <>
            {" "}
            Centro: {number(cell.center[1], 7)}, {number(cell.center[0], 7)}.
          </>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          className="min-h-11"
          onClick={() =>
            download(
              `zenea-${data.fromYear}-${data.toYear}.geojson`,
              "application/geo+json",
              JSON.stringify(earthMapGeoJson(data), null, 2),
            )
          }
        >
          <IconDownload className="size-4" />
          GeoJSON de celdas
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="min-h-11"
          onClick={exportSvg}
        >
          <IconDownload className="size-4" />
          Guardar vista SVG
        </Button>
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed">
        La diferencia no es un porcentaje de terreno cambiado ni identifica
        causas. Los píxeles del borde pueden mezclar jardín y calles. El GeoJSON
        exporta el perímetro y los centros de las celdas.
      </p>
      <p className="text-muted-foreground text-xs leading-relaxed">
        Fuente:{" "}
        <a
          className="underline underline-offset-4"
          href="https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_SATELLITE_EMBEDDING_V1_ANNUAL"
          target="_blank"
          rel="noreferrer"
        >
          AlphaEarth / Google Earth Engine
        </a>
        . Perímetro exterior:{" "}
        <a
          className="underline underline-offset-4"
          href={data.boundarySource}
          target="_blank"
          rel="noreferrer"
        >
          OpenStreetMap
        </a>
        , con jardineras interiores incluidas. Consulta: {date}, Querétaro.
      </p>
    </section>
  );
}
