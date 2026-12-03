import { IconFocusCentered, IconMinus, IconPlus } from "@tabler/icons-react";
import {
  moveRouteMap,
  routeMapView,
  routeMapWidth,
  type RouteMapView,
} from "@openbot/shared/route-map";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";

type ImageView = { src: string; view: RouteMapView; trace: boolean };
export type RouteMapReceipt = { workflowId: string; callId: string };
const idle = { x: 0, y: 0 };

export function RouteMap({ receipt, provider }: { receipt: RouteMapReceipt; provider: string }) {
  const [requested, request] = useState<{ view?: RouteMapView }>({});
  const [image, setImage] = useState<ImageView>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [offset, setOffset] = useState(idle);
  const drag = useRef<{ x: number; y: number; id: number } | undefined>(undefined);
  const objectUrl = useRef<string | undefined>(undefined);
  const width = useRef(0);
  const endpoint = `/api/multi-agent/route-map/${encodeURIComponent(receipt.workflowId)}/${encodeURIComponent(receipt.callId)}`;
  const scale = provider.startsWith("Google") ? 256 : 512;

  useEffect(() => () => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (requested.view) {
      params.set("lon", requested.view.lon.toFixed(6));
      params.set("lat", requested.view.lat.toFixed(6));
      params.set("zoom", String(requested.view.zoom));
    }
    setLoading(true);
    setFailed(false);
    void (async () => {
      try {
        const response = await fetch(endpoint + (params.size ? "?" + params : ""), { signal: controller.signal });
        if (!response.ok) throw new Error("Mapa no disponible");
        const view = routeMapView.parse(JSON.parse(response.headers.get("X-OpenDuet-Map-View") ?? "null"));
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const src = URL.createObjectURL(blob);
        if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = src;
        setImage({ src, view, trace: response.headers.get("X-OpenDuet-Map-Trace") === "1" });
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) {
          setOffset(idle);
          setLoading(false);
        }
      }
    })();
    return () => controller.abort();
  }, [endpoint, requested]);

  const usable = Boolean(image && !loading);
  function zoom(delta: number) {
    if (image && usable) request({ view: { ...image.view, zoom: Math.min(20, Math.max(1, image.view.zoom + delta)) } });
  }
  function move(x: number, y: number, inputWidth: number) {
    if (!image || !usable || inputWidth <= 0) return;
    const pixels = routeMapWidth / inputWidth;
    request({ view: moveRouteMap(image.view, x * pixels, y * pixels, scale) });
  }
  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    drag.current = undefined;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (event.type === "pointerup" && Math.hypot(dx, dy) > 3) {
      move(dx, dy, width.current);
    } else {
      setOffset(idle);
    }
  }

  return (
    <section aria-label="Mapa interactivo de la ruta" data-slot="route-map" className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">{provider}</span>
        <div role="group" aria-label="Controles del mapa" className="flex gap-1">
          <Button variant="outline" size="sm" aria-label="Acercar mapa" disabled={!usable || image?.view.zoom === 20} onClick={() => zoom(1)}>
            <IconPlus className="size-4" />
          </Button>
          <Button variant="outline" size="sm" aria-label="Alejar mapa" disabled={!usable || image?.view.zoom === 1} onClick={() => zoom(-1)}>
            <IconMinus className="size-4" />
          </Button>
          <Button variant="outline" size="sm" aria-label="Centrar en la ruta" disabled={loading} onClick={() => request({})}>
            <IconFocusCentered className="size-4" />
          </Button>
        </div>
      </div>
      <div
        role="region"
        aria-label="Vista del mapa de ruta"
        aria-busy={loading}
        tabIndex={image ? 0 : undefined}
        data-map-zoom={image?.view.zoom}
        data-map-center={image ? `${image.view.lat},${image.view.lon}` : undefined}
        className="relative grid aspect-video w-full touch-none select-none place-items-center overflow-hidden rounded-lg border border-border bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        style={{ cursor: usable ? (offset.x || offset.y ? "grabbing" : "grab") : undefined }}
        onPointerDown={event => {
          if (!usable || !event.isPrimary || event.button !== 0) return;
          drag.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
          width.current = event.currentTarget.clientWidth;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const start = drag.current;
          if (start?.id === event.pointerId) setOffset({ x: event.clientX - start.x, y: event.clientY - start.y });
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={event => {
          const directions: Record<string, [number, number]> = {
            ArrowLeft: [54, 0], ArrowRight: [-54, 0], ArrowUp: [0, 54], ArrowDown: [0, -54],
          };
          const direction = directions[event.key];
          if (direction) {
            event.preventDefault();
            move(direction[0], direction[1], event.currentTarget.clientWidth);
          } else if (event.key === "+" || event.key === "-") {
            event.preventDefault();
            zoom(event.key === "+" ? 1 : -1);
          }
        }}
      >
        {image && <img
          src={image.src}
          alt={image.trace ? "Mapa con el trayecto calculado" : "Mapa con el origen y el destino"}
          draggable={false}
          className="pointer-events-none h-full w-full object-contain"
          style={{ transform: `translate(${offset.x}px,${offset.y}px)` }}
        />}
        {loading && <span role="status" className="absolute bottom-2 left-2 rounded-md bg-background px-2 py-1 text-xs text-foreground">Cargando mapa…</span>}
        {failed && <div role="alert" className="absolute inset-0 grid place-items-center bg-background/95 p-4 text-center">
          <div className="space-y-2">
            <p>El mapa de {provider} no está disponible.</p>
            <Button variant="outline" size="sm" onClick={() => request({ ...requested })}>Reintentar mapa</Button>
          </div>
        </div>}
      </div>
      {image && <p className="text-xs text-muted-foreground">
        {image.trace ? "Arrastra para mover el mapa." : "Esta consulta guardó los puntos A y B sin el trazado."}
      </p>}
    </section>
  );
}
