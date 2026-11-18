import {
  INTERACTIVE_CARDS_READY,
  INTERACTIVE_CARDS_TOOL,
} from "@openbot/shared/interactive-cards";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { AuditInitiator } from "../audit";

export function interactiveCardsTool(initiator: AuditInitiator): GrantedTool {
  const parameters = z.strictObject({
    title: z.string().trim().min(1).max(100),
    cards: z
      .array(
        z.strictObject({
          title: z.string().trim().min(1).max(100),
          detail: z.string().trim().min(1).max(500),
          url: z.url({ protocol: /^https?$/ }).optional(),
        }),
      )
      .min(1)
      .max(8),
  });
  return {
    name: INTERACTIVE_CARDS_TOOL,
    ref: `openduet/${INTERACTIVE_CARDS_TOOL}`,
    initiator,
    description:
      "Show one concise card for a result, or a horizontal carousel of 2–8 comparable cards when the user wants to browse options. Give each card a short title, useful detail and optionally an existing HTTP(S) source URL. Use the person's language and never invent sources. For charts, maps, diagrams, calculators or simulations, use the generated UI tools instead.",
    parameters,
    async execute(args) {
      return parameters.safeParse(args).success
        ? INTERACTIVE_CARDS_READY
        : "Refused. Provide a title and between one and eight valid cards.";
    },
  };
}
