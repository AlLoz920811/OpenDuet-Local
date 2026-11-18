import {
  OUTLOOK_ACCOUNT_KEYS,
  OUTLOOK_TABLE_READY,
  OUTLOOK_TABLE_TOOL,
} from "@openbot/shared/outlook-table";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { AuditInitiator } from "../audit";

export function outlookTableTool(initiator: AuditInitiator): GrantedTool {
  const parameters = z.strictObject({
    account: z
      .enum(OUTLOOK_ACCOUNT_KEYS)
      .optional()
      .describe(
        "work for the work account, personal for Outlook personal. Omit for both.",
      ),
    from: z.iso.date().optional().describe("First local date to include."),
    through: z.iso.date().optional().describe("Last local date to include."),
  });
  return {
    name: OUTLOOK_TABLE_TOOL,
    ref: `openduet/${OUTLOOK_TABLE_TOOL}`,
    initiator,
    parameters,
    description:
      "Open an interactive table of the person's imported Outlook emails when asked to show, browse or filter their Outlook messages, including requests in Spanish or any other language. Use this directly for a table rather than fetching emails or generating a Markdown table. Leave filters unspecified unless the person requested them. Both Outlook accounts are included by default.",
    async execute(args) {
      const parsed = parameters.safeParse(args ?? {});
      if (!parsed.success)
        return "Refused. Use valid Outlook filters and dates (YYYY-MM-DD).";
      const { from, through } = parsed.data;
      if (from && through && from > through)
        return "Refused. The first date must be on or before the last date.";
      return OUTLOOK_TABLE_READY;
    },
  };
}
