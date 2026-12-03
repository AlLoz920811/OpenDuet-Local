import { createHash } from "node:crypto";
import { win32 } from "node:path";
import { EXCEL_WRITE_TOOLS } from "../../plugins/excel-live";
import { OFFICE_WRITE_TOOLS } from "../../plugins/google-office-rest";
import { refFromToolName } from "../../plugins/plugin-store/model";

export function documentResource(
  toolName: string,
  args: Record<string, unknown>,
) {
  const [plugin, operation] = refFromToolName(toolName)?.split("/") ?? [];
  let target: string | undefined;
  if (
    plugin === "google-drive" &&
    OFFICE_WRITE_TOOLS.includes(operation) &&
    typeof args.fileId === "string"
  )
    target = args.fileId.trim();
  if (
    plugin === "excel-live" &&
    EXCEL_WRITE_TOOLS.includes(operation) &&
    typeof args.workbook === "string"
  )
    target = win32.normalize(args.workbook.trim()).toLowerCase();
  if (target)
    return `document:${plugin}:${createHash("sha256").update(target).digest("hex")}`;
}

/** Focus-dependent actions must not switch windows or tabs between steps. */
export function desktopUse(name: string): "interaction" | "operation" | undefined {
  const ref = refFromToolName(name) ?? name;
  if (/^windows-desktop\//.test(ref))
    return ref.endsWith("/list_windows") ? "operation" : "interaction";
  if (/^blender-local\//.test(ref))
    return ref.endsWith("/status") ? "operation" : "interaction";
  if (/^(?:host_|host-access\/)/.test(ref)) return "operation";
  if (/^computer_(?:navigate|select_tab|close_tab|read|snapshot|screenshot|click|type|key|scroll|set_viewport)$/.test(name))
    return "interaction";
  if (name.startsWith("computer_")) return "operation";
}
