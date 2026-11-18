import type { ToolCall } from "./contracts";

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function receiptObject(
  call: ToolCall,
  options?: { allowTruncated: boolean },
): JsonObject | undefined {
  if (call.state !== "completed" || typeof call.result !== "string") return;
  let value: unknown = call.result;
  for (let i = 0; i < 4; i++) {
    if (typeof value !== "string") break;
    const envelope = value.match(
      /^CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="connector result">\n([\s\S]*)\n<\/untrusted_data>$/,
    );
    try {
      value = JSON.parse(
        (envelope?.[1] ?? value).replace(
          /<\\\/untrusted_data/gi,
          "</untrusted_data",
        ),
      );
    } catch {
      return;
    }
  }
  if (
    !object(value) ||
    value.error ||
    value.isError ||
    value.failed ||
    value.refused ||
    value.ok === false ||
    value.success === false ||
    (value.truncated && !options?.allowTruncated)
  )
    return;
  const unsuccessful =
    /^(?:fail(?:ed|ure)?|error|refused|rejected|denied|forbidden|unauthorized|cancell?ed|aborted|timed[_ -]?out)$/i;
  for (const status of [value.status, value.state, value.statusCode]) {
    if (typeof status === "number" && status >= 400) return;
    if (
      typeof status === "string" &&
      (unsuccessful.test(status.trim()) || /^[45]\d{2}$/.test(status.trim()))
    )
      return;
  }
  return value;
}
