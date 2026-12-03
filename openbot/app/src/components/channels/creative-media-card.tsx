import type { CreativeMedia, MediaAsset } from "@openbot/shared/creative-media";
import {
  IconExternalLink,
  IconMaximize,
  IconMinimize,
  IconPhoto,
  IconPlayerPlayFilled,
  IconRefresh,
  IconVideo,
} from "@tabler/icons-react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { InvocationState } from "./tool-invocation";

export const compactChatImage = "block h-auto max-h-60 max-w-[min(100%,22rem)] rounded-lg object-contain";

export function Movie({
  url,
  onUnavailable,
  linkText,
}: {
  url: string;
  onUnavailable?: () => void;
  linkText?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const sync = () =>
      setExpanded(
        document.fullscreenElement === panel.current && Boolean(panel.current),
      );
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  function changeOpen(value: boolean) {
    if (!value) {
      video.current?.pause();
      if (
        document.fullscreenElement &&
        document.fullscreenElement === panel.current
      )
        void document.exitFullscreen().catch(() => {});
      setExpanded(false);
    }
    setOpen(value);
  }
  async function expand() {
    if (document.fullscreenElement === panel.current && panel.current)
      await document.exitFullscreen();
    else if (expanded) setExpanded(false);
    else if (panel.current?.requestFullscreen) {
      try {
        await panel.current.requestFullscreen();
      } catch {
        setExpanded(true);
      }
    } else setExpanded(true);
  }
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {linkText ? (
        <DialogTrigger className="text-left underline underline-offset-2 hover:no-underline">
          {linkText}
        </DialogTrigger>
      ) : <DialogTrigger
        aria-label="Reproducir video"
        className="group relative grid aspect-video max-h-60 w-full place-items-center overflow-hidden rounded-lg bg-black text-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white"
      >
        <video
          src={url.split("#", 1)[0] + "#t=0.01"}
          preload="metadata"
          muted
          playsInline
          aria-hidden
          onError={onUnavailable}
          className="absolute inset-0 size-full object-contain"
        />
        <span className="relative grid size-11 place-items-center rounded-full bg-black/75 transition-colors group-hover:bg-black">
          <IconPlayerPlayFilled size={19} aria-hidden />
        </span>
      </DialogTrigger>}
      <DialogContent
        ref={panel}
        showCloseButton={false}
        className={
          expanded
            ? "inset-0 h-dvh max-h-none w-screen max-w-none translate-0 rounded-none"
            : "max-w-4xl gap-3"
        }
      >
        <div className="flex items-center justify-between gap-3">
          <DialogTitle>Video generado</DialogTitle>
          <div className="flex gap-1">
            <button
              type="button"
              aria-label={
                expanded ? "Reducir reproductor" : "Expandir reproductor"
              }
              aria-pressed={expanded}
              onClick={() => void expand()}
              className="grid size-10 place-items-center rounded-lg hover:bg-duet-tile"
            >
              {expanded ? (
                <IconMinimize size={19} />
              ) : (
                <IconMaximize size={19} />
              )}
            </button>
            <DialogClose className="rounded-lg px-3 hover:bg-duet-tile">
              Cerrar
            </DialogClose>
          </div>
        </div>
        {broken && <p role="alert">No pude reproducir este video.</p>}
        {open && (
          <video
            ref={video}
            src={url}
            controls
            playsInline
            autoPlay
            onError={() => setBroken(true)}
            onCanPlay={() => setBroken(false)}
            className={expanded
              ? "min-h-0 w-full flex-1 rounded-lg bg-black object-contain"
              : "min-h-0 max-h-[65svh] w-full rounded-lg bg-black object-contain"}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
type Update = MediaAsset & {
  status?: string;
  completedFrames?: number;
  totalFrames?: number;
};
type PhaseListener = (key: string, phase: InvocationState) => void;
export function chatMediaStatus(thread: string, call: string, role?: string) {
  const bot = role === "orchestrator" ? "openduet" : role ?? "openduet";
  return "/api/multi-agent/media-status/chat/" + encodeURIComponent(thread) + "/" +
    encodeURIComponent(call) + "/{job}?bot=" + encodeURIComponent(bot);
}
export function creativeStatusOptions(endpoint: string | undefined, local = false) {
  return queryOptions({
    queryKey: ["creative-status", endpoint],
    enabled: Boolean(endpoint),
    queryFn: async ({ signal }): Promise<Update> => {
      const response = await fetch(endpoint!, { signal });
      if (!response.ok) throw new Error("Estado no disponible");
      return response.json();
    },
    retry: 1,
    staleTime: 10_000,
    refetchInterval: ({ state: q }) =>
      q.status === "error" || q.data?.url || q.data?.failed || ["verified", "failed"].includes(q.data?.status ?? "")
        ? false : local ? 3000 : 15000,
  });
}
function Tile({
  kind,
  asset,
  state,
  mediaPhase,
  statusBase,
  onPhase,
}: {
  kind: CreativeMedia["kind"];
  asset: MediaAsset;
  state: InvocationState;
  mediaPhase?: CreativeMedia["phase"];
  statusBase?: string;
  onPhase: PhaseListener;
}) {
  const subject = kind === "image" ? "imagen" : "video";
  const [badUrl, setBadUrl] = useState("");
  const endpoint =
    asset.statusUrl ??
    (asset.id && statusBase
      ? statusBase.replace("{job}", encodeURIComponent(asset.id))
      : undefined);
  const read = useQuery({
    ...creativeStatusOptions(endpoint, Boolean(asset.statusUrl)),
    enabled: Boolean(
      endpoint &&
      (!asset.url || badUrl === asset.url) &&
      !asset.failed &&
      state !== "failed",
    ),
  });
  const update = read.data;
  const url =
    (badUrl === asset.url ? update?.url : asset.url) ??
    update?.url ??
    (asset.statusUrl && update?.status === "verified"
      ? asset.statusUrl + "/video.mp4"
      : undefined);
  const failed =
    mediaPhase === "failed" ||
    (!mediaPhase && state === "failed") ||
    asset.failed ||
    update?.failed ||
    update?.status === "failed";
  const reportedPercent =
    update?.totalFrames && typeof update.completedFrames === "number"
      ? Math.min(
          99,
          Math.floor((100 * update.completedFrames) / update.totalFrames),
        )
      : (update?.progress ?? asset.progress);
  const percent = typeof reportedPercent === "number" && Number.isFinite(reportedPercent)
    ? Math.round(Math.max(0, Math.min(100, reportedPercent)))
    : undefined;
  const pending =
    !failed &&
    !read.isError &&
    (mediaPhase
      ? mediaPhase === "processing" || mediaPhase === "verifying"
      : state === "pending" || state === "executing" || Boolean(endpoint || asset.id));
  const approval = state === "waiting" && !url &&
    (!mediaPhase || mediaPhase === "waiting" || mediaPhase === "processing");
  const unavailable = Boolean(badUrl && (badUrl === url || !url));
  const key = asset.id ?? asset.statusUrl ?? asset.url;
  const phase = failed
    ? "failed"
    : read.isError || unavailable
      ? "uncertain"
      : url
        ? "completed"
        : "executing";
  useEffect(() => {
    if (key) onPhase(key, phase);
  }, [key, phase, onPhase]);
  const label = failed
    ? "La generación falló"
    : unavailable
      ? "No se pudo abrir el archivo"
      : read.isError
        ? "No se pudo consultar el progreso"
        : approval
          ? "Esperando aprobación"
          : mediaPhase === "cancelled"
            ? "Generación cancelada"
            : mediaPhase === "waiting"
              ? "Generación en pausa"
              : mediaPhase === "verifying"
                ? "Comprobando " + (kind === "image" ? "la imagen" : "el video")
                : pending ? "Generando " + subject : "Resultado sin confirmar";
  const ready = Boolean(url && !failed && !unavailable);
  const MediaIcon = kind === "image" ? IconPhoto : IconVideo;
  return (
    <figure
      data-creative-media={kind}
      className="w-full min-w-0 max-w-[22rem] rounded-xl border border-duet-line bg-duet-tile p-2 text-duet-ink"
    >
      {url && ready ? (
        kind === "video" ? (
          <Movie url={url} onUnavailable={() => setBadUrl(url)} />
        ) : (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            aria-label="Abrir imagen original"
            className="group relative grid min-h-11 place-items-center rounded-lg bg-duet-card outline-none focus-visible:ring-2 focus-visible:ring-duet-accent"
          >
            <img
              className={compactChatImage}
              src={url}
              alt="Imagen generada"
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setBadUrl(url)}
            />
            <span className="absolute right-2 bottom-2 grid size-9 place-items-center rounded-md bg-duet-tile text-duet-ink-2 group-hover:text-duet-ink">
              <IconExternalLink size={17} aria-hidden />
            </span>
          </a>
        )
      ) : (
        <div className="flex min-h-32 flex-col items-center justify-center gap-2 px-3 py-4 text-center text-sm">
          {pending && !approval && !unavailable ? (
            <span role="progressbar" aria-label={"Progreso de " + subject}
              aria-valuenow={percent} className="relative grid size-10 shrink-0 place-items-center text-duet-ink-2">
              {percent === undefined ? (
                <span className="absolute inset-0 rounded-full border-2 border-duet-line border-t-duet-accent motion-safe:animate-spin" />
              ) : (
                <span className="absolute inset-0 rounded-full"
                  style={{ background: `conic-gradient(var(--duet-accent) ${percent}%, transparent 0)` }} />
              )}
              <span aria-hidden className="relative grid size-9 place-items-center rounded-full bg-duet-tile">
                {percent === undefined ? <MediaIcon size={18} /> : <span className="text-xs font-medium tabular-nums">{percent}%</span>}
              </span>
            </span>
          ) : <MediaIcon size={22} aria-hidden className="text-duet-ink-2" />}
          <span role="status" className="font-medium">{label}</span>
          {(read.isError || unavailable) && (
            <button
              type="button"
              onClick={() => {
                setBadUrl("");
                if (endpoint) void read.refetch();
              }}
              className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-duet-ink-2 underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-duet-accent"
            >
              <IconRefresh size={14} />
              Volver a consultar
            </button>
          )}
        </div>
      )}
      {ready && (
        <figcaption className="px-2 pt-2 pb-1 text-sm text-duet-ink-2">
          <span role="status">Generación terminada</span>
        </figcaption>
      )}
    </figure>
  );
}
export function CreativeMediaCard({
  media,
  state,
  statusBase,
  onPhase,
}: {
  media: CreativeMedia;
  state: InvocationState;
  statusBase?: string;
  onPhase: PhaseListener;
}) {
  return (
    <div className="grid gap-2">
      {(media.assets.length ? media.assets : [{}]).map((asset, i) => (
        <Tile
          key={i}
          asset={asset}
          kind={media.kind}
          state={state}
          mediaPhase={media.phase}
          statusBase={statusBase}
          onPhase={onPhase}
        />
      ))}
    </div>
  );
}
