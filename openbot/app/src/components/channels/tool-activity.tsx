import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import { mediaKind } from "@openbot/shared/creative-media";
import {
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { researchRoleOfTool } from "@openbot/shared/research";
import { EARTH_AREA_CALL } from "@openbot/shared/earth-change-map";
import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import {
  humanise,
  ownToolLabel,
  personToolLabel,
  readToolName,
} from "@/lib/plugins/tool-name";
import {
  asText,
  REFUSAL_MARKER,
  toolResultDeclined,
  toolResultFailed,
} from "@/lib/plugins/tool-result";
import { readTeamBotConsent } from "@/lib/team-bots";
import { browserStepDetails, isBrowserStep } from "./browser-activity";
import { AgentProgressBubble } from "./agent-work-progress";
import type { VisibleChatItem } from "./chat-messages";
import { ToolInvocation } from "./tool-invocation";
import { isWorkflowControlTool } from "./workflow-display";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** Adjacent tool calls in one transcript batch. */
export type ToolGroup = {
  kind: "tools";
  id: string;
  steps: ToolItem[];
};
export type TranscriptItem = VisibleChatItem | ToolGroup;

/**
 * Fold adjacent tool calls into one row, so a reply that searched, read two pages and checked Drive
 * reads as one thing the Bot did rather than four lines before the answer.
 *
 * Only calls drawn as a plain line are folded: browser steps, connector (MCP) tools, and any other
 * tool the app has no component for, such as an external agent's `run_command`. A tool the app draws
 * itself, a chart or a request for help, stays where it is, and so does a refusal that asks the
 * person to connect their own account, because a question for the person must never sit behind a
 * disclosure. A single call on its own keeps its own line; one browser step is still a group, as it
 * always was, so the row does not change shape when the second step arrives.
 *
 * `isDrawn` says which tools the app draws itself; the transcript reads it from `useDrawnTool`.
 *
 * The group takes its first step's id, so the row keeps its identity while later steps stream in.
 */
export function groupToolSteps(
  items: readonly VisibleChatItem[],
  isDrawn: (name: string) => boolean,
): TranscriptItem[] {
  const grouped: TranscriptItem[] = [];
  let run: ToolItem[] = [];
  const close = () => {
    const [first] = run;
    if (!first) return;
    if (run.length === 1 && !isBrowserStep(first)) grouped.push(first);
    else grouped.push({ kind: "tools", id: first.id, steps: run });
    run = [];
  };
  for (const item of items) {
    if (item.kind === "tool" && foldable(item, isDrawn)) {
      run.push(item);
      continue;
    }
    close();
    grouped.push(item);
  }
  close();
  return grouped;
}

export function foldable(item: ToolItem, isDrawn: (name: string) => boolean): boolean {
  if (isBrowserStep(item)) return true;
  const name = item.toolCall.function.name;
  if (mediaKind(name)) return false;
  if (isWorkflowControlTool(name)) return false;
  if (name === EARTH_AREA_CALL) return false;
  if (!name.startsWith("mcp__") && isDrawn(name)) return false;
  /*
   * The app-access card is drawn from a server tool's answer, so no renderer registers it and the
   * registry cannot say so. Never folded — not even while its answer is still on the way, or the
   * card would land inside a group and then jump out of it.
   */
  if (name === SHOW_APP_ACCESS_TOOL) return false;
  return !asksThePerson(item.result);
}

const NOTHING_DRAWN: readonly { name: string }[] = [];

/**
 * Whether the app draws a tool itself, read from CopilotKit's own renderer registry.
 *
 * Read from the registry rather than kept as a list here, because every `useRenderTool` and
 * `useFrontendTool` already registers its name there, and a list would fall behind the first tool
 * added without it. Taken from the context directly, not through `useCopilotKit`, because that
 * throws outside a provider and the transcript is drawn without one in places. With no provider
 * nothing is drawn. A `*` renderer draws every tool it is asked about, so nothing outside MCP folds.
 */
export function useDrawnTool(): (name: string) => boolean {
  const copilotkit = useContext(CopilotKitContext)?.copilotkit;
  const subscribe = useCallback(
    (onChange: () => void) =>
      copilotkit
        ? copilotkit.subscribe({ onRenderToolCallsChanged: onChange })
            .unsubscribe
        : () => {},
    [copilotkit],
  );
  const renderers = useSyncExternalStore(
    subscribe,
    () => copilotkit?.renderToolCalls ?? NOTHING_DRAWN,
  );
  return useMemo(() => {
    const names = new Set(renderers.map((renderer) => renderer.name));
    return names.has("*") ? () => true : (name) => names.has(name);
  }, [renderers]);
}

/**
 * Whether this refusal is a question for the person rather than a line about what a Bot did.
 *
 * Both of these draw a card with something to press — a Team Bot asking to act as them, and an app
 * they cannot use yet (not connected, lost at the vendor, or a team account nobody connected) — and neither may sit behind a disclosure for the same reason: a question
 * nobody can see is a conversation that has stopped without saying so.
 */
function asksThePerson(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  if (!answer.startsWith(REFUSAL_MARKER)) return false;
  const body = answer.slice(REFUSAL_MARKER.length).trim();
  return readTeamBotConsent(body) !== null || readConnectPrompt(body) !== null;
}

type StepKind = "search" | "fetch" | "browser" | "connector" | "tool";

export type StepDetails = {
  id: string;
  kind: StepKind;
  label: string;
  /** What it was done to: a query, a page, a connector. Muted beside the label. */
  detail?: string;
  href?: string;
  pending: boolean;
  failed: boolean;
  refused: boolean;
  reason?: string;
  /** Pages a browser step opened, or a fetch read; zero for anything else. */
  pages: number;
  /** The connector a connector step reached, said the way a person would. */
  connector?: string;
  /** What it did to the person's own things, done: "Searched your email". Named in a summary. */
  person?: string;
  /** What it is, while it waits on the person's answer: "Waiting for your OK to send your email". */
  waiting?: string;
  inputs: [string, string][];
  output?: string;
};

function objectOf(value: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const found = value.find(
        (entry): entry is string => typeof entry === "string" && !!entry.trim(),
      );
      if (found) return found.trim();
    }
  }
  return undefined;
}

function urlsOf(args: Record<string, unknown>): string[] {
  const urls = Array.isArray(args.urls) ? args.urls : [args.url];
  return urls.filter(
    (url): url is string => typeof url === "string" && !!url.trim(),
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** "google-drive" as "Google Drive". */
function connectorName(key: string): string {
  return key
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}

/** A value from a tool's arguments, short enough for one line. */
function inputValue(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

export function stepDetails(step: ToolItem): StepDetails {
  const args = objectOf(step.toolCall.function.arguments);
  const inputs = Object.entries(args).map(
    ([key, value]) => [key, inputValue(value)] as [string, string],
  );
  if (isBrowserStep(step)) {
    const browser = browserStepDetails(step);
    return {
      id: step.id,
      kind: "browser",
      label: browser.label ?? "Utilizado el navegador",
      ...(browser.title ? { detail: browser.title } : {}),
      ...(browser.href ? { href: browser.href } : {}),
      pending: browser.pending,
      failed: browser.failed,
      refused: false,
      ...(browser.reason ? { reason: browser.reason } : {}),
      pages: browser.visited ? 1 : 0,
      inputs,
    };
  }

  const name = step.toolCall.function.name;
  const answer = step.result === undefined ? undefined : asText(step.result);
  // The person declining on the card is not a result either: nothing was done.
  const refused =
    (answer?.startsWith(REFUSAL_MARKER) ?? false) ||
    toolResultDeclined(step.result);
  const body = refused ? answer?.slice(REFUSAL_MARKER.length).trim() : answer;
  // This deployment's own tools answer the model, not the person; see `ServerToolLine`.
  const own = ownToolLabel(name) !== null;
  const outcome = {
    id: step.id,
    pending: step.result === undefined,
    failed: !refused && toolResultFailed(step.result, name),
    refused,
    inputs,
    ...(body && !own ? { output: body } : {}),
  };
  // Not a connector: one of this deployment's own tools, or one an external agent runs itself.
  // Named in words, never as an identifier.
  if (!name.startsWith("mcp__"))
    return {
      ...outcome,
      kind: "tool",
      label:
        (outcome.failed || outcome.refused
          ? null
          : ownToolLabel(name, outcome.pending)) ?? humanise(name),
      ...personOf(name, outcome),
      pages: 0,
    };

  const [, server = "", ...rest] = name.split("__");
  const role = researchRoleOfTool(server, rest.join("__"));
  // Running, a line says what is happening now ("Searching your email"); done, what happened.
  // A refused or failed step is named plainly ("Send your email"), never as though it happened.
  const { label, detail } = readToolName(
    name,
    outcome.failed || outcome.refused ? "plain" : outcome.pending,
  );
  const urls = role === "fetch" ? urlsOf(args) : [];
  const base = { ...outcome, label };
  if (role === "search") {
    const query = firstString(
      args.query,
      args.objective,
      args.search_queries,
      args.queries,
    );
    return {
      ...base,
      kind: "search",
      ...(query ? { detail: query } : {}),
      pages: 0,
    };
  }
  if (role === "fetch") {
    const [first, ...more] = urls;
    const href = first && /^https?:\/\//.test(first) ? first : undefined;
    return {
      ...base,
      kind: "fetch",
      ...(first
        ? {
            detail: more.length
              ? `${hostOf(first)} y ${more.length} más`
              : hostOf(first),
          }
        : {}),
      ...(href && !more.length ? { href } : {}),
      pages: Math.max(urls.length, 1),
    };
  }
  return {
    ...base,
    kind: "connector",
    ...(detail ? { detail } : {}),
    ...personOf(name, outcome),
    pages: 0,
    connector: connectorName(server),
  };
}

/**
 * What a step did to the person's own things, for a summary to name, and only what is true of it:
 * "Searched your email" once it finished, "Waiting for your OK to send your email" while a send
 * waits on its card, and nothing for a step that was refused or failed, which the line counts as an
 * issue instead.
 */
function personOf(
  name: string,
  outcome: { pending: boolean; failed: boolean; refused: boolean },
): { person?: string; waiting?: string } {
  if (outcome.failed || outcome.refused) return {};
  const waiting = personToolLabel(name, "waiting");
  if (outcome.pending) return waiting ? { person: waiting, waiting } : {};
  const person = personToolLabel(name, "done");
  return person ? { person } : {};
}

export function ToolActivity({
  group,
  active,
  plan,
}: {
  group: ToolGroup;
  plan?: string;
  /** This is the newest row of a turn still in flight, so a step without a result is running. */
  active: boolean;
}) {
  const steps = group.steps.map(stepDetails);
  return (
    <div className="space-y-3">
      {plan ? <AgentProgressBubble>{plan}</AgentProgressBubble> : null}
      <ul className="space-y-2">
        {group.steps.map(({ toolCall }, index) => {
          const step = steps[index]!;
          const state = step.failed || step.refused ? "failed"
            : !step.pending ? "completed"
            : active ? "executing"
            : step.waiting ? "waiting" : "uncertain";
          return (
            <li key={toolCall.id}>
              <ToolInvocation name={toolCall.function.name} state={state} />
            </li>
          );
        })}
      </ul>
      <PendingApprovals
        toolCallIds={group.steps.map((step) => step.toolCall.id)}
      />
    </div>
  );
}
