import {
  createContext,
  useContext,
  lazy,
  Suspense,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDots } from "@tabler/icons-react";
import { TaskCarousel } from "./task-carousel";
import { DecisionPrompt, PillButton } from "@/components/duet/decision-prompt";
import type { WorkflowActivity } from "@openbot/shared/multiagent-observability";
import { SERVICE_PAYMENT_NOTICE } from "@openbot/shared/service-payment";
import { type LocationFailure, locationFailureMessages } from "@openbot/shared/location-permission";
import { z } from "zod";
import { AgentChatBubble } from "@/components/channels/chat-speaker";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { ConversationTimeline, PersonalTimeline, JobTimeline, TimelineOutlet, TimelineRow } from "@/components/channels/conversation-timeline";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  isOpenJob as open,
  jobStatus as status,
  progressAnswer,
  managementIntent,
  managementSkillSlug,
  deletionCandidates,
  deletionQuestion,
  type DeletionItem,
  type ProgressJob,
} from "@/lib/channels/job-progress";
import type { Message } from "@ag-ui/core";
import { client } from "@/lib/client";
import { readThreadMessages } from "@/lib/copilot/thread-messages";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ChatTaskNumber } from "@/components/channels/chat-task-label";
import type { ComposerDraft } from "@/components/channels/composer";
import { promptSuggestion } from "@/components/channels/prompt-suggestion";
import { messageText } from "@/lib/voice/agent-bridge";
import { decisionLanguage } from "@/lib/plugins/chat-activity";
import { newId } from "@/lib/new-id";

type Job = ProgressJob & {
  prompt: string;
  channel: string;
  answer: string | null;
  created: string;
  admission?: string;
};
const submittedAt = (job: Job) =>
  Number(job.admission) || Date.parse(job.created) / 1_000 || 0;
const progressExchange = z.object({
  id: z.string(),
  at: z.number(),
  question: z.string().max(4000),
  targets: z.array(z.object({id:z.string(),number:z.number(),title:z.string()})).optional(),
  decision: z.enum(["kept","removed"]).optional(),
  fromMenu: z.boolean().optional(),
  historyOnly: z.boolean().optional(),
  references:z.array(z.string()).optional(),
  answer: z.string(),
});
type ProgressExchange = z.infer<typeof progressExchange>;
const recentChecks = z.array(progressExchange).max(20);
const endpoint = "/api/openduet/chat-jobs";
const LiveChannel = lazy(() =>
  import("@/components/channels/channel-chat").then((m) => ({
    default: m.ChannelChat,
  })),
);
const Board = createContext<{
  send: (draft: ComposerDraft) => Promise<boolean>;
  reportLocationFailure: (text: string, failure: LocationFailure) => Promise<void>;
  banner: ReactNode;
  transcripts: ReactNode;
  suggestion?: string;
  suggestionKey?: string;
} | null>(null);
export const usePersonalBoard = () => useContext(Board);

function JobTranscript({
  job,
  taskNumber,
  bot,
  select,
  remove,
  togglePause,
  changing,
  reply,
}: {
  job: Job;
  taskNumber: number | null;
  bot: string;
  select: () => void;
  remove: () => void;
  togglePause: () => void;
  changing: boolean;
  reply: (text: string) => void;
}) {
  const channel = useMemo(
    () => ({
      id: job.channel,
      name: job.title,
      agentIds: [bot],
      threadId: job.thread,
      active: true,
      lastMessageAt: null,
    }),
    [bot, job.channel, job.thread, job.title],
  );
  const locationFailed = job.phase === "failed" &&
    Object.values(locationFailureMessages).some((message) => message === job.answer);
  const history = useQuery({
    enabled: !open(job) && !locationFailed,
    queryKey: ["personal-job-history", job.thread, job.phase],
    queryFn: async () => {
      const stored = await readThreadMessages(job.thread, bot);
      if (stored.availability !== "ready")
        throw new Error("No se pudo leer el historial.");
      return stored.messages;
    },
    refetchInterval: open(job) ? 1800 : false,
    staleTime: open(job) ? 1000 : 60000,
    retry: 2,
  });
  const seenMessages = useRef<readonly Message[]>([]);
  const remember = useMemo(() => (value: readonly Message[]) => { seenMessages.current = value; }, []);
  const wasLive = useRef(false);
  if (open(job)) wasLive.current = true;
  const stored = history.data?.length ? history.data : seenMessages.current;
  const messages: Message[] = stored.length ? [...stored] : [{ id: job.id, role: "user", content: job.prompt }];
  const explainedFailure = locationFailed ||
    (job.phase === "failed" && job.answer === SERVICE_PAYMENT_NOTICE);
  if (
    (job.phase === "completed" || explainedFailure) &&
    job.answer && (wasLive.current || !history.isLoading) &&
    !messages.some((m) => m.role === "assistant" && m.content === job.answer)
  )
    messages.push({
      id: job.id + "-answer",
      role: "assistant",
      content: job.answer,
    });
  const menu = (
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Opciones del trabajo"
          className="absolute left-0 top-0 z-10 inline-flex size-8 items-center justify-center rounded-md bg-duet-card text-duet-ink-2 opacity-0 hover:text-duet-ink focus-visible:opacity-100 group-hover/job:opacity-100 data-[popup-open]:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <IconDots size={16} aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={select}>
            Continuar este trabajo
          </DropdownMenuItem>
          {open(job) && job.intent !== "delete" && (
            <DropdownMenuItem onClick={togglePause} disabled={changing}>
              {job.intent === "pause" ? "Reanudar tarea" : "Pausar tarea"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onClick={remove}
            disabled={changing || job.intent === "delete"}
          >
            {open(job) ? "Eliminar tarea" : "Eliminar del historial"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
  );
  return (
    <JobTimeline.Provider value={{ id: job.id, title: job.title, created: Date.parse(job.created), live: wasLive.current, menu, remember: open(job) ? remember : undefined }}>
      <ChatTaskNumber.Provider value={taskNumber}>
        {job.phase === "queued" ? (
          <TimelineRow id="prompt" first><Bubble align="end" variant="muted" className="ml-auto max-w-[85%]">
            <BubbleContent className="duet-face type-message">{job.prompt}</BubbleContent>
          </Bubble></TimelineRow>
        ) : open(job) ? (
          <Suspense fallback={<TimelineRow id="prompt" first><p className="text-right type-message">{job.prompt}</p></TimelineRow>}>
            <LiveChannel
              channel={channel}
              runtimeAgentId={bot}
              embeddedPrompt={{ id: job.id, role: "user", content: job.prompt }}
              task={{
                busy: job.phase !== "input",
                durable: true,
                send: async (input) => reply(input.text),
              }}
            />
          </Suspense>
        ) : (
          <ConversationProvider ask={reply} threadId={job.thread}>
            <ChatTranscript
              embedded
              messages={messages}
              busy={job.phase === "running" && job.intent === "run"}
              contentClassName="max-w-none min-h-0 gap-3 p-0"
            />
          </ConversationProvider>
        )}
      </ChatTaskNumber.Provider>
      {job.phase === "failed" && !explainedFailure && (
        <TimelineRow id="job-failure"><p role="status" className="type-caption text-duet-ink-2">{status(job)}</p></TimelineRow>
      )}
    </JobTimeline.Provider>
  );
}
export function PersonalBoard({
  bot,
  channelId,
  children,
}: {
  bot: string;
  channelId: string;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const key = ["personal-board", bot];
  const boardQuery = {
    queryKey: key,
    queryFn: () =>
      client<Job[]>(endpoint + "?bot=" + encodeURIComponent(bot), "jobs"),
  };
  const board = useQuery({
    ...boardQuery,
    refetchInterval: (q) => (q.state.data?.some(open) ? 750 : 3500),
  });
  const storageKey = "openduet:progreso:" + channelId;
  const [checks, setChecks] = useState<ProgressExchange[]>(() => {
    try {
      return recentChecks.parse(
        JSON.parse(sessionStorage.getItem(storageKey) ?? "[]"),
      );
    } catch {
      return [];
    }
  });
  const recentProgress = useRef(checks);
  const jobs = board.data ?? [];
  const active = jobs.filter((job) => open(job) && job.intent !== "delete").sort((a,b) => a.number - b.number);
  const showTaskNumbers = active.length > 1;
  const [selected, setSelected] = useState<string | null>(null);
  const deciding = useRef(false);
  const [error, setError] = useState("");
  const [changing, setChanging] = useState(false);
  const admissions = useRef(Promise.resolve());
  const retryKeys = useRef(new Map<string, string>());
  const current = jobs.find((j) => j.id === selected);
  const [historyLimit, setHistoryLimit] = useState(12);
  const [scrollTarget, setScrollTarget] = useState("");
  const feed = useMemo(() => new ConversationTimeline("openduet:timeline:" + channelId), [channelId]);
  const latest = current ?? jobs.at(-1);
  const lastSubmitted = jobs.reduce<Job | undefined>((last, job) =>
    job.intent === "delete" || job.phase === "deleted" || (last && submittedAt(last) > submittedAt(job))
      ? last : job, undefined);
  const source = (current?.intent !== "delete" && current?.phase !== "deleted" ? current : undefined) ?? lastSubmitted;
  const answer = source && !jobs.some(open) ? source.answer?.trim() : undefined;
  const history = source && answer && qc.getQueryData<Message[]>(["personal-job-history", source.thread, source.phase]);
  const lastResponse = history && history.findLast(message => message.role === "assistant" && messageText(message).trim());
  const suggestion = source && answer
    ? (history && lastResponse && messageText(lastResponse).trim() === answer ? promptSuggestion(history) : undefined)
      ?? promptSuggestion([
        { id: source.id, role: "user", content: source.prompt },
        { id: source.id + "-final", role: "assistant", content: answer },
      ])
    : undefined;
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const control = async (job: Pick<Job, "id">, action: string) => {
    setChanging(true);
    setError("");
    try {
      await client(endpoint + "/" + job.id + "/" + action, { method: "POST" });
      await refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "No se pudo actualizar el trabajo.",
      );
    } finally {
      setChanging(false);
    }
  };
  function saveChecks(items: ProgressExchange[]) {
    recentProgress.current = items;
    setChecks(items);
    try { sessionStorage.setItem(storageKey, JSON.stringify(items)); } catch { /* Keep the live exchange. */ }
  }
  function appendCheck(check: ProgressExchange) {
    saveChecks([...recentProgress.current,check].slice(-20));
    setScrollTarget(check.id);
  }
  function askRemove(job:Job) {
    const target={id:job.id,number:job.number,title:job.title};
    appendCheck({id:newId(),at:Date.now(),fromMenu:true,historyOnly:!open(job),targets:[target],
      question:"",answer:deletionQuestion([target],false,!open(job))});
  }
  async function decideRemoval(check: ProgressExchange, remove: boolean) {
    const targets=check.targets;
    if (!targets?.length || deciding.current || recentProgress.current.find(c=>c.id===check.id)?.decision) return;
    deciding.current=true;
    setChanging(true);
    setError("");
    try {
      if (remove) {
        await client(endpoint+"/delete-selection",{method:"POST",body:{bot,ids:targets.map(j=>j.id),historyOnly:check.historyOnly}});
      }
      saveChecks(recentProgress.current.map(c=>c.id===check.id ? {...c,decision:remove?"removed":"kept"} : c));
      if (remove) {
        if (targets.some(j=>j.id===selected)) setSelected(null);
        await refresh();
      }
    } catch(e) {
      setError(e instanceof Error ? e.message : "No pude actualizar las tareas. Inténtalo de nuevo.");
    } finally { deciding.current=false;setChanging(false); }
  }
  async function follow(
    job: Job,
    text: string,
    messageId: string,
    attachmentIds: string[] = [],
    skillIds: string[] = [],
  ) {
    await client(endpoint + "/" + job.id + "/reply", {
      method: "POST",
      body: { bot, text, key: messageId, attachmentIds, skillIds },
    });
    await qc.invalidateQueries({
      queryKey: ["personal-job-history", job.thread],
    });
    await refresh();
    setScrollTarget(job.id);
  }
  function skillRequest(draft: ComposerDraft) {
    if (draft.attachments.length || draft.commandIds.some(c => c !== managementSkillSlug)) return null;
    if (managementIntent(draft.text)) return draft.text;
    return draft.commandIds.includes(managementSkillSlug) ? "/" + managementSkillSlug + " " + draft.text : null;
  }
  async function reportLocationFailure(text: string, failure: LocationFailure) {
    const id = await client<string>(endpoint + "/location-failure", "id", {
      method: "POST",
      body: { bot, key: newId(), text, failure },
    });
    await refresh();
    setScrollTarget(id);
  }
  function send(draft: ComposerDraft) {
    if (skillRequest(draft) !== null) return admit(draft);
    // Only serialize acknowledgements. Each accepted job runs on its own worker turn.
    const result = admissions.current.then(() => admit(draft));
    admissions.current = result.then(() => undefined, () => undefined);
    return result;
  }
  async function admit(draft: ComposerDraft) {
    if (draft.revisionOf || (draft.agentId && draft.agentId !== bot))
      return false;
    const attachmentIds = draft.attachments.map((a) => {
      const id = (a.metadata as { attachmentId?: unknown } | undefined)
        ?.attachmentId;
      if (typeof id !== "string")
        throw new Error("Espera a que termine la carga del archivo.");
      return id;
    });
    setError("");
    try {
      const suggested = Boolean(source && suggestion && draft.text === suggestion && !attachmentIds.length && !draft.commandIds.length);
      const request = skillRequest(draft);
      if (request !== null) {
        const intent = managementIntent(request);
        const selection = suggested && source ? source.id : selected;
        const previous = recentProgress.current.at(-1);
        const references = previous?.references ?? previous?.targets?.map(j=>j.id) ?? [];
        const expected = intent?.action === "delete" ? deletionCandidates(intent.target, jobs, selection,references).map(j=>j.id) : undefined;
        const result = await client<{answer: string; jobs?: ProgressJob[]; targets?: DeletionItem[]; references?: string[]}>(
          endpoint + "/skills/" + managementSkillSlug, "result", {method: "POST", body: {bot, text: request, selected: selection, expected, references}});
        const snapshot = result.jobs;
        const answer = !snapshot || intent?.action !== "status" ? result.answer : suggested && source && !snapshot.some(j => j.id === source.id)
          ? "Ese trabajo ya se eliminó."
          : progressAnswer(intent.target, snapshot, selection, (thread) =>
          qc
            .getQueryCache()
            .findAll({
              queryKey: ["conversation-workflow-activity"],
              predicate: (q) =>
                q.meta?.progressThread === thread &&
                q.isActive() &&
                Date.now() - q.state.dataUpdatedAt < 5000,
            })
            .flatMap((q) => {
              const workflow = q.state.data as
                | WorkflowActivity
                | null
                | undefined;
              return workflow ? [workflow] : [];
            }),
        );
        const check = {
          id: newId(),
          at: Date.now(),
          question: draft.text,
          answer,
        };
        appendCheck({...check,targets:result.targets,references:result.references});
        return true;
      }
      const number = draft.text.match(
        /^\s*[#@]?tarea\s+(\d+)\s*[:·,\-]\s*(.+)$/is,
      );
      const continuing =
        /^(?:[¿¡]?(?:por qu[eé]|c[oó]mo as[ií]|qu[eé] m[aá]s|y (?:si|eso)|expl[ií]came (?:eso|m[aá]s)|dame otro ejemplo|contin[uú]a con eso|hazlo m[aá]s)|(?:res[uú]melo|ac[lá]ralo)\b)/iu.test(
          draft.text.trim(),
        );
      if (!suggested && !number && !current && continuing && active.length > 1)
        throw new Error("Selecciona la tarea a la que se refiere tu mensaje.");
      const target = suggested ? source : number
        ? active.find((j) => j.number === Number(number[1]))
        : (current ?? (continuing ? (active[0] ?? latest) : undefined));
      if (number && !target)
        throw new Error("Ese número de tarea ya no está activo.");
      const text = number?.[2] ?? draft.text;
      const identity = JSON.stringify([
        target?.id,
        text,
        attachmentIds,
        draft.commandIds,
      ]);
      const requestKey = retryKeys.current.get(identity) ?? newId();
      retryKeys.current.set(identity, requestKey);
      if (target) {
        await follow(
          target,
          text,
          requestKey,
          attachmentIds,
          draft.commandIds,
        );
        setSelected((id) => id === target.id ? null : id);
      } else {
        const id = await client<string>(endpoint, "id", {
          method: "POST",
          body: {
            bot,
            text,
            key: requestKey,
            attachmentIds,
            skillIds: draft.commandIds,
          },
        });
        await refresh();
        setScrollTarget(id);
      }
      retryKeys.current.delete(identity);
      return true;
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "No se pudo enviar el trabajo.",
      );
      throw e;
    }
  }
  const displayed = jobs.filter(
    (job, i) => open(job) || i >= jobs.length - historyLimit,
  );
  const timeline = [
    ...displayed.map((job) => ({
      id: job.id,
      at: Date.parse(job.created),
      element: (
        <JobTranscript
          key={job.id}
          job={job}
          bot={bot}
          taskNumber={
            showTaskNumbers && open(job) && job.intent !== "delete" ? job.number : null
          }
          select={() => setSelected(job.id)}
          remove={() => askRemove(job)}
          togglePause={() =>
            void control(job, job.intent === "pause" ? "resume" : "pause")
          }
          changing={changing}
          reply={(text) =>
            void follow(job, text, newId()).catch((e) =>
              setError(e.message),
            )
          }
        />
      ),
    })),
    ...checks.map((check) => ({
      id: check.id,
      at: check.at,
      element: (
        <JobTimeline.Provider key={check.id} value={{ id: check.id, title: "", created: check.at, live: false }}>
        <TimelineRow id="status" at={check.at}><section data-status-check={check.id}
          aria-label="Consulta de progreso" className="flex min-w-0 flex-col gap-3">
          {!check.fromMenu && <Bubble
            align="end"
            variant="muted"
            className="max-w-[85%] *:data-[slot=bubble-content]:bg-duet-user"
          >
            <BubbleContent className="duet-face type-message rounded-[var(--duet-radius-bubble)] px-4 py-3">
              {check.question}
            </BubbleContent>
          </Bubble>}
          {check.targets?.length ? <DecisionPrompt
            actor="orchestrator" role={check.decision ? undefined : "alertdialog"} aria-label="Confirmar eliminación"
            question={check.answer}
            status={check.decision === "kept" ? "De acuerdo, conservé tu selección." :
              check.decision === "removed" ? "Listo, retiré tu selección del tablero y conservé los archivos." : null}>
            <PillButton disabled={changing} onClick={()=>void decideRemoval(check,false)}>Conservar {check.targets.length===1?"la tarea":"las tareas"}</PillButton>
            <PillButton disabled={changing} onClick={()=>void decideRemoval(check,true)} primary>Eliminar {check.targets.length===1?"la tarea":"las tareas"}</PillButton>
          </DecisionPrompt> : <AgentChatBubble role="orchestrator" final>
            <p className="whitespace-pre-line" role="status">
              {decisionLanguage(check.answer)}
            </p>
          </AgentChatBubble>}
        </section></TimelineRow>
        </JobTimeline.Provider>
      ),
    })),
  ].sort((a, b) => a.at - b.at);
  const transcripts = (
    <>
      {displayed.length < jobs.length && (
        <button
          type="button"
          className="type-caption text-duet-ink-2 hover:underline"
          onClick={() => setHistoryLimit((n) => n + 12)}
        >
          Mostrar trabajos anteriores
        </button>
      )}
      <PersonalTimeline.Provider value={feed}>
        <div hidden>{timeline.map(item => item.element)}</div>
        <TimelineOutlet timeline={feed} scrollTarget={scrollTarget} clear={setScrollTarget}/>
      </PersonalTimeline.Provider>
    </>
  );
  const banner = (
    <>
      {(error || board.isError) && (
        <p
          role="alert"
          className="type-caption rounded-lg bg-duet-card p-2 text-duet-red"
        >
          {error || "No se pudo leer el estado de los trabajos."}
        </p>
      )}
      {showTaskNumbers && (
        <TaskCarousel jobs={active} selected={selected} changing={changing} onSelect={setSelected}
          onToggle={job => void control(job, job.intent === "pause" ? "resume" : "pause")}
          onRemove={askRemove} />
      )}
      {current && (
        <button
          className="type-caption mb-1 text-duet-ink-2"
          onClick={() => setSelected(null)}
        >
          Respondiendo a «{current.title}» · Volver a nuevo trabajo
        </button>
      )}
    </>
  );
  return (
    <Board.Provider value={{ send, reportLocationFailure, banner, transcripts, suggestion, suggestionKey: suggestion && source
      ? `${source.id}:${source.admission ?? source.created}` : undefined }}>
      {children}
    </Board.Provider>
  );
}
