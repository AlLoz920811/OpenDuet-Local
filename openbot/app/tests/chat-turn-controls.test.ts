import { expect, test } from "bun:test";
import { displayedMessage, revisedMessageId, revisionContent } from "../src/components/channels/message-revisions";
import { workSections, workDuration } from "../src/components/channels/work-sections";
import type { TranscriptItem } from "../src/components/channels/tool-activity";

test("successive edits keep their original turn and never strip ordinary user content", () => {
  const first = revisedMessageId("original", "v2");
  const second = revisedMessageId(first, "v3");
  const wire = revisionContent("line one\nline two »", "edited\ntext");
  expect(second).toBe("edit:v3:original");
  expect(displayedMessage(second, wire)).toBe("edited\ntext");
  expect(displayedMessage("original", wire)).toBe(wire);
});

const words = (id: string, role: "user" | "assistant"): TranscriptItem => ({ kind: "text", id, role, text: id });
const tool = (id: string): TranscriptItem => ({ kind: "tool", id, result: "ok", toolCall: { id, type: "function", function: { name: id, arguments: "{}" } } });
test("disclosure owns only its completed turn and leaves answers, cards and pending actions visible", () => {
  const rows = [words("u", "user"), words("plan", "assistant"), tool("list_files"), tool("chart"), tool("approval"), words("answer", "assistant"), words("next", "user"), tool("live"), words("stream", "assistant")];
  const state = workSections(rows, true, (name) => name === "chart", new Set(["approval"]), () => true);
  expect([...state.owners.keys()]).toEqual(["plan", "list_files"]);
  expect(state.headers.get("plan")?.prompt).toBe("u");
  expect(workDuration(3750000)).toBe("1 h 2 min 30 s");
  expect(workDuration(400)).toBe("menos de un segundo");
});
