import { isWorkflowControlTool } from "./workflow-display";
import { mediaKind, isMediaQuote } from "@openbot/shared/creative-media";
import { foldable, type TranscriptItem } from "./tool-activity";
import { USER_STOP_ACTIVITY } from "./transcript-messages";

// These registered computer renderers only report a step. Their output belongs with the work log.
const receiptTools = new Set([
  "load_tools", "computer_read", "computer_snapshot", "computer_type", "computer_click", "computer_key",
  "computer_list_files", "computer_read_file", "computer_project_instructions", "computer_run_command",
  "computer_write_file", "computer_scroll",
]);

export type WorkSection = { prompt: string; steps: string[] };

export function workSections(
  thread: readonly TranscriptItem[], busy: boolean, isDrawn: (name: string) => boolean,
  pending: ReadonlySet<string>, isPersonal: (text: string, replay?: boolean) => boolean,
) {
  const headers = new Map<string, WorkSection>();
  const owners = new Map<string, string>();
  let prompt = "";
  let rows: TranscriptItem[] = [];
  const close = () => {
    if (!prompt) return;
    const final = rows.findLast((row) => row.kind === "text" && row.role === "assistant" ||
      row.kind === "activity" && row.message.activityType === USER_STOP_ACTIVITY);
    if (!final) return;
    const steps = rows.filter((row) => {
      if (row === final) return false;
      if (row.kind === "text") return row.role === "assistant";
      if (row.kind === "tools") return row.steps.every((step) => step.result !== undefined && !pending.has(step.id));
      if (row.kind !== "tool" || row.result === undefined || pending.has(row.id)) return false;
      if (mediaKind(row.toolCall.function.name)) return isMediaQuote(row.toolCall.function.arguments,row.result);
      return foldable(row, isDrawn) || isWorkflowControlTool(row.toolCall.function.name) ||
        receiptTools.has(row.toolCall.function.name);
    }).map((row) => row.id);
    // Cards after the answer keep their position. The disclosure always precedes the answer.
    const first = rows.find((row) => row === final || row.id === steps[0])!;
    headers.set(first.id, { prompt, steps });
    for (const id of steps) owners.set(id, prompt);
  };
  for (const row of thread) {
    if (row.kind === "attachments") {
      close();
      prompt = row.id.replace(/:attachments$/, "");
      rows = [];
    } else if (row.kind === "text" && row.role === "user") {
      if (row.id !== prompt) close();
      prompt = isPersonal(row.text, row.taskInput?.replay) ? row.id : "";
      rows = [];
    } else rows.push(row);
  }
  if (!busy) close();
  return { headers, owners };
}

export function workDuration(milliseconds: number) {
  if (milliseconds < 1000) return "menos de un segundo";
  const total = Math.floor(milliseconds / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  return [hours && `${hours} h`, minutes && `${minutes} min`, seconds && `${seconds} s`].filter(Boolean).join(" ");
}
