import {decisionLanguage} from "@/lib/plugins/chat-activity";
import { useState } from "react";
import { z } from "zod";
import { DecisionPrompt, PillButton } from "@/components/duet/decision-prompt";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";


/**
 * Human-in-the-loop gallery components. `respond` resolves the suspended Bot run, and completed
 * cards render the recorded answer rather than active controls.
 */

/** What the render props carry. Narrowed here so each component reads as its own small contract. */
type Waiting<T> =
  | {
      status: "inProgress";
      args: Partial<T>;
      respond: undefined;
      result: undefined;
    }
  | {
      status: "executing";
      args: T;
      respond: (result: unknown) => Promise<void>;
      result: undefined;
    }
  | { status: "complete"; args: T; respond: undefined; result: string };

export const ApprovalCardProps = z.object({
  title: z.string().describe("What is being approved, in a few words"),
  summary: z
    .string()
    .describe("What the person is agreeing to, in one or two sentences"),
  details: z
    .array(z.object({ label: z.string(), value: z.string() }))
    .optional()
    .describe(
      "The facts they need in order to decide, e.g. amount, vendor, date",
    ),
  approveLabel: z.string().optional().describe("Defaults to Approve"),
  rejectLabel: z.string().optional().describe("Defaults to Decline"),
});

type ApprovalArgs = z.infer<typeof ApprovalCardProps>;

export function ApprovalCard(props: Waiting<ApprovalArgs> & { name?: string }) {
  const { args, status, respond } = props;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const answer = async (decision: "approved" | "declined") => {
    if (!respond || sending) return;
    setSending(true);
    setError("");
    try { await respond({ decision }); }
    catch {
      setSending(false);
      setError("No se pudo guardar tu decisión. Inténtalo de nuevo.");
    }
  };

  if (status === "inProgress") return <p role="status">Preparando la solicitud…</p>;
  const detail = args.details?.map(d => d.label + ": " + d.value).join(", ");
  const title = args.title.trim().replace(/^[¿\s]+|[?.!\s]+$/g, "");
  const summary = args.summary.trim().replace(/[.?!]+$/, "");
  const context = [summary && summary !== title ? summary : "", detail].filter(Boolean).join(". ");
  const question = (args.title.trim().startsWith("¿") ? "¿" + title : "¿Apruebas «" + title + "»") +
    (context ? " (" + context + ")" : "") + "?";
  const decided = status === "complete" && readDecision(props.result);
  return (
    <DecisionPrompt question={question} error={error}
      status={status === "complete" ? decided === "approved" ? "Aprobado" : decided === "declined" ? "Rechazado" : "Solicitud cerrada" : null}>
      <PillButton disabled={sending} onClick={() => void answer("declined")}>{decisionLanguage(args.rejectLabel || "Rechazar")}</PillButton>
      <PillButton disabled={sending} onClick={() => void answer("approved")} primary>{decisionLanguage(args.approveLabel || "Aprobar")}</PillButton>
    </DecisionPrompt>
  );
}


export const ChoiceCardProps = z.object({
  title: z.string().describe("The question being asked"),
  summary: z
    .string()
    .optional()
    .describe("Any context the person needs to choose"),
  options: z
    .array(
      z.object({
        id: z
          .string()
          .describe("What comes back to you when this one is picked"),
        label: z.string(),
        description: z.string().optional(),
      }),
    )
    .describe("The options, in the order they should be offered"),
});

type ChoiceArgs = z.infer<typeof ChoiceCardProps>;

export function ChoiceCard(props: Waiting<ChoiceArgs>) {
  const { args, status, respond } = props;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  if (status === "inProgress") return <p role="status">Preparando la pregunta…</p>;
  const chosen = status === "complete" ? readChoice(props.result) : undefined;
  const title = args.title.trim().replace(/^[¿\s]+|[?.!\s]+$/g, "");
  const question = "¿" + title + (args.summary?.trim() ? " (" + args.summary.trim().replace(/[.!?]+$/, "") + ")" : "") + "?";
  return (
    <DecisionPrompt question={question} error={error}
      status={status === "complete" ? args.options.find(o => o.id === chosen)?.label ?? "Solicitud cerrada" : null}>
      {args.options.map(option => (
        <PillButton key={option.id} disabled={sending}
          onClick={async () => {
            if (!respond || sending) return;
            setSending(true);
            setError("");
            try { await respond({ choice: option.id, label: option.label }); }
            catch {
              setSending(false);
              setError("No se pudo guardar tu elección. Inténtalo de nuevo.");
            }
          }}>
          <span>{decisionLanguage(option.label)}{option.description && <span className="type-label mt-1 block font-normal">{decisionLanguage(option.description)}</span>}</span>
        </PillButton>
      ))}
    </DecisionPrompt>
  );
}

/**
 * Read completed answers defensively from the runtime's serialized tool result.
 */
function readResult(
  result: string | undefined,
): Record<string, unknown> | undefined {
  if (!result) return undefined;
  try {
    const parsed = JSON.parse(result);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function readDecision(
  result: string | undefined,
): "approved" | "declined" | undefined {
  const value = readResult(result)?.decision;
  return value === "approved" || value === "declined" ? value : undefined;
}

function readChoice(result: string | undefined): string | undefined {
  const value = readResult(result)?.choice;
  return typeof value === "string" ? value : undefined;
}

/**
 * `kind: "decision"` is what makes these suspend the run: they are registered with
 * `useHumanInTheLoop` rather than as ordinary tools, and the person's answer IS the tool result, so
 * there is no confirmation line to give the model.
 */
export const GALLERY: GalleryComponent[] = [
  {
    name: "askApproval",
    title: "Aprobación",
    kind: "decision",
    description:
      "Pida a la persona que apruebe o declina algo que solo pueden decidir, y AGUA para su respuesta: un plan, un curso de acción, un paso que no tiene ninguna herramienta se pausará. No lo use para confirmar una llamada a una herramienta que envía un mensaje, paga, signos, borra o cambia un registro: que la llamada se detiene por sí misma y muestra a la persona la acción exacta con Rechazar, Permitir una vez y Siempre, por lo que pedir primero se le da la razón.",
    parameters: ApprovalCardProps,
    Component: ApprovalCard as GalleryComponent["Component"],
    preview: {
      // The whole interaction, because that is what this component is handed: it suspends a run,
      // so its arguments arrive wrapped in the state of the decision it is waiting on.
      status: "executing",
      args: {
        title: "¿Reembolsar esta orden?",
        summary:
          "The customer was charged twice for the same order and the second charge has not settled.",
        details: [
          { label: "Monto", value: "$128.40" },
          { label: "Cliente", value: "Northwind Traders" },
          { label: "Orden", value: "2043" },
        ],
        approveLabel: "Refund",
      },
      respond: async () => {},
    },
  },
  {
    name: "askChoice",
    title: "Elección",
    kind: "decision",
    description:
      "Pídale a la persona que elija una de varias opciones, y AGUA por su respuesta. Utilice cuando usted no puede adivinar de forma sensata cuál era su significado. Se le da el id de la opción que eligieron.",
    parameters: ChoiceCardProps,
    Component: ChoiceCard as GalleryComponent["Component"],
    preview: {
      status: "executing",
      args: {
        title: "¿A qué ambiente debería ir esto?",
        summary: "The build is green and nothing else is queued.",
        options: [
          {
            id: "staging",
            label: "Estabilización",
            description: "Seguro y reversible",
          },
          {
            id: "production",
            label: "Producción",
            description: "Clientes en vivo",
          },
        ],
      },
      respond: async () => {},
    },
  },
];
