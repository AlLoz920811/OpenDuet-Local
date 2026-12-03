import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Message } from "@ag-ui/core";
import { MessageScrollerItem, useMessageScroller } from "@/components/ui/message-scroller";

type Position = { at: number; seq: number };
type Tail = "conclusion" | "media";
type Slot = Position & { key: string; job: string; tail?: Tail; host: (node: HTMLDivElement | null) => void };
const retainedPositions = 5000;

// Keep the order in which this chat received new rows. Tokens and tool-state
// updates reuse their existing slot. Only identifiers and positions are stored.
export class ConversationTimeline {
  private slots = new Map<string, Slot>();
  private positions = new Map<string, Position>();
  private listeners = new Set<() => void>();
  private snapshot: Slot[] = [];
  private sequence = 0;
  private pendingSave = false;
  readonly opened = Date.now();
  constructor(private readonly storageKey: string) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      if (!Array.isArray(saved)) return;
      for (const entry of saved.slice(-retainedPositions)) {
        if (!Array.isArray(entry)) continue;
        const [key, pos] = entry;
        if (typeof key !== "string" || !Number.isFinite(pos?.at) || !Number.isSafeInteger(pos?.seq)) continue;
        this.positions.set(key, pos);
        this.sequence = Math.max(this.sequence, pos.seq);
      }
    } catch { /* An unavailable cache does not interrupt a live conversation. */ }
  }
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  read = () => this.snapshot;
  private publish() {
    const ordered = [...this.slots.values()].sort((a, b) => a.at - b.at || a.seq - b.seq);
    const lastActivity = new Map<string, Slot>();
    const tails = new Map<string, Slot[]>();
    for (const row of ordered) {
      if (!row.tail) lastActivity.set(row.job, row);
      else {
        let tail = tails.get(row.job);
        if (!tail) tails.set(row.job, tail = []);
        tail.push(row);
      }
    }
    for (const tail of tails.values())
      tail.sort((a, b) => Number(a.tail === "media") - Number(b.tail === "media"));
    // A media card keeps its identity while new dialogue moves ahead of it.
    this.snapshot = ordered.flatMap(row => {
      const last = lastActivity.get(row.job);
      if (row.tail) return last ? [] : [row];
      return last === row ? [row, ...(tails.get(row.job) ?? [])] : [row];
    });
    this.listeners.forEach(notify => notify());
  }
  attach(key: string, job: string, at: number, host: Slot["host"], tail?: Tail) {
    let position = this.positions.get(key);
    if (!position) {
      position = { at, seq: ++this.sequence };
      this.positions.set(key, position);
      if (!this.pendingSave) {
        this.pendingSave = true;
        queueMicrotask(() => {
          this.pendingSave = false;
          try {
            const recent = [...this.positions].slice(-retainedPositions);
            localStorage.setItem(this.storageKey, JSON.stringify(recent));
          } catch { /* Live ordering still works when browser storage is full. */ }
        });
      }
    }
    const slot = { key, job, host, tail, ...position };
    this.slots.set(key, slot);
    this.publish();
    return () => {
      if (this.slots.get(key) !== slot) return;
      this.slots.delete(key);
      this.publish();
    };
  }
}

export const PersonalTimeline = createContext<ConversationTimeline | null>(null);
export const JobTimeline = createContext<{
  id: string;
  created: number;
  live: boolean;
  title: string;
  menu?: ReactNode;
  remember?: (messages: readonly Message[]) => void;
} | null>(null);

const TurnMediaHost = createContext<HTMLDivElement | null>(null);

/** A regular transcript keeps the same media placement without the parallel job board. */
export function TranscriptMediaTurn({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return <TurnMediaHost.Provider value={host}>
    {children}
    <div ref={setHost} className="space-y-2 empty:hidden" />
  </TurnMediaHost.Provider>;
}

export function TimelineRow({ id, first = false, at, tail, children }: {
  id: string; first?: boolean; at?: number; tail?: Tail; children: ReactNode;
}) {
  const timeline = useContext(PersonalTimeline);
  const job = useContext(JobTimeline);
  const mediaHost = useContext(TurnMediaHost);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const jobId = job?.id;
  const key = JSON.stringify([jobId, first ? "prompt" : id]);
  // A never-observed historical transcript has no per-message arrival clock.
  // Keep its native sequence near its dated prompt until a known position exists.
  const fallback = job && !job.live && job.created < (timeline?.opened ?? 0) ? job.created : undefined;
  const when = first ? job?.created : at ?? fallback;
  useLayoutEffect(() => {
    if (timeline && jobId) return timeline.attach(key, jobId, when ?? Date.now(), setHost, tail);
  }, [timeline, key, jobId, when, tail]);
  if (!timeline || !job) return tail === "media" && mediaHost ? createPortal(children, mediaHost) : <>{children}</>;
  if (!host) return null;
  return createPortal(first ? (
    <div className="group/job relative min-w-0" data-personal-job={job.id} role="region" aria-label={`Trabajo · ${job.title}`}>
      {job.menu}{children}
    </div>
  ) : children, host);
}

export function TimelineOutlet({ timeline, scrollTarget, clear }: {
  timeline: ConversationTimeline; scrollTarget: string; clear: (value: string) => void;
}) {
  const rows = useSyncExternalStore(timeline.subscribe, timeline.read, timeline.read);
  const { scrollToEnd, scrollToMessage } = useMessageScroller();
  useLayoutEffect(() => {
    if (!scrollTarget) return;
    const target = rows.findLast(row => row.job === scrollTarget);
    if (!target) return;
    const moved = target === rows.at(-1) ? scrollToEnd({ behavior: "instant" })
      : scrollToMessage(target.key, { align: "end", behavior: "instant" });
    if (moved) clear("");
  }, [rows, scrollTarget, clear, scrollToEnd, scrollToMessage]);
  return rows.map(row => (
    <MessageScrollerItem
      key={row.key}
      messageId={row.key}
      ref={row.host}
      data-timeline-job={row.job}
      data-timeline-tail={row.tail}
      className="empty:hidden [&:has(>[data-slot=message-scroller-item]:only-child:empty)]:hidden"
    />
  ));
}
