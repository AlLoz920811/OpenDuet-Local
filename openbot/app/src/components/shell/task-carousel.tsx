import { useEffect, useRef, useState } from "react";
import { IconPlayerPause, IconPlayerPlay, IconX } from "@tabler/icons-react";
import { decisionLanguage } from "@/lib/plugins/chat-activity";
import { jobStatus, type ProgressJob } from "@/lib/channels/job-progress";

type BannerJob = ProgressJob & { prompt: string };

export { taskCaption } from "@openbot/shared/chat-job-title";

const controlClass = "inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-duet-ink-2 hover:bg-duet-tile focus-visible:outline-2";

export function TaskCarousel<T extends BannerJob>({ jobs, selected, changing, onSelect, onToggle, onRemove }: {
  jobs: T[]; selected: string | null; changing: boolean;
  onSelect: (id: string | null) => void; onToggle: (job: T) => void; onRemove: (job: T) => void;
}) {
  const [cursor, setCursor] = useState({ id: jobs[0]!.id, index: 0 });
  const strip = useRef<HTMLDivElement>(null);
  const dots = useRef<HTMLDivElement>(null);
  const found = jobs.findIndex(j => j.id === cursor.id);
  const index = found >= 0 ? found : Math.min(cursor.index, jobs.length - 1);
  const job = jobs[index]!;
  const next = (index + 1) % jobs.length;
  const nextId = jobs[next]!.id;
  useEffect(() => {
    if (job.id !== cursor.id || index !== cursor.index) setCursor({id: job.id, index});
  }, [job.id, index, cursor.id, cursor.index]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (changing || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
          strip.current?.matches(":hover, :focus-within")) return;
      setCursor({id: nextId, index: next});
    }, 6000);
    return () => window.clearInterval(timer);
  }, [job.id, nextId, next, changing]);
  useEffect(() => {
    const track = dots.current;
    const mark = track?.children[index] as HTMLElement | undefined;
    if (track && mark && track.scrollWidth > track.clientWidth) track.scrollLeft = mark.offsetLeft - (track.clientWidth - mark.offsetWidth) / 2;
  }, [index, jobs.length]);
  return <div ref={strip} role="region" aria-label="Trabajos en curso" aria-roledescription="carrusel"
    className="mb-2 min-w-0 rounded-xl border border-duet-hair bg-duet-card px-2 pt-1">
    <div data-board-job={job.id} className="flex min-w-0 items-center gap-1">
      <button type="button" className="min-w-0 flex-1 rounded-md px-1 py-1 text-left focus-visible:outline-2"
        aria-pressed={selected === job.id} title={decisionLanguage(job.title)}
        onClick={() => onSelect(selected === job.id ? null : job.id)}>
        <strong key={job.id} className="task-caption block whitespace-normal text-pretty [overflow-wrap:anywhere] text-sm font-semibold text-duet-ink">#Tarea {job.number} · {decisionLanguage(job.title)}</strong>
        <span className="type-caption block whitespace-normal text-duet-ink-2">{jobStatus(job, jobs)}</span>
      </button>
      <button type="button" className={controlClass} disabled={changing}
        aria-label={`${job.intent === "pause" ? "Reanudar" : "Pausar"} tarea ${job.number}`} onClick={() => onToggle(job)}>
        {job.intent === "pause" ? <IconPlayerPlay size={16}/> : <IconPlayerPause size={16}/>}
      </button>
      <button type="button" className={controlClass} disabled={changing} aria-label={`Eliminar tarea ${job.number}`} onClick={() => onRemove(job)}><IconX size={16}/></button>
    </div>
    <div ref={dots} role="group" aria-label="Posiciones de las tareas" className="relative mx-auto flex w-fit max-w-full items-center overflow-x-auto [scrollbar-width:none]">
      {jobs.map((task, i) => <button type="button" key={task.id} className="position-hit" aria-current={i === index ? "step" : undefined}
        aria-label={`Mostrar tarea ${task.number} · ${decisionLanguage(task.title)}`}
        onClick={() => setCursor({id: task.id, index: i})}
        onKeyDown={e => {
          const target = e.key === "ArrowRight" ? (i + 1) % jobs.length : e.key === "ArrowLeft" ? (i + jobs.length - 1) % jobs.length : undefined;
          if (target === undefined) return;
          e.preventDefault();
          (dots.current?.children[target] as HTMLButtonElement)?.focus({preventScroll: true});
          setCursor({id: jobs[target]!.id, index: target});
        }}><span className="position-dot" aria-hidden/></button>)}
    </div>
  </div>;
}
