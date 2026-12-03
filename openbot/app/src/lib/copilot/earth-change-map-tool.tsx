import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  EARTH_AREA_CALL,
  earthAreaInput,
  earthChangeMapSchema,
} from "@openbot/shared/earth-change-map";
import { useMemo } from "react";
import { z } from "zod";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import { EarthChangeMap } from "@/components/channels/earth-change-map";
import { InteractiveSurface } from "@/components/channels/interactive-surface";
import { asText, withoutUntrustedEnvelope } from "@/lib/plugins/tool-result";

export function readEarthMapResult(result: string) {
  try {
    const data = JSON.parse(withoutUntrustedEnvelope(asText(result)));
    const parsed = earthChangeMapSchema.safeParse(data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
function EarthMapCard({ result }: { result: unknown }) {
  const map = useMemo(
    () => (typeof result === "string" ? readEarthMapResult(result) : null),
    [result],
  );
  if (result === undefined)
    return (
      <p role="status" className="text-muted-foreground text-sm">
        Analizando las celdas del Jardín Zenea…
      </p>
    );
  if (!map)
    return (
      <p role="alert" className="text-sm">
        {typeof result === "string"
          ? withoutUntrustedEnvelope(asText(result)).slice(0, 400)
          : "No se recibió un mapa válido. La consulta no se reintentó automáticamente."}
      </p>
    );
  return (
    <InteractiveSurface title="Mapa de cambios del terreno">
      <EarthChangeMap data={map} />
    </InteractiveSurface>
  );
}
const workflowResult = z.object({
  id: z.string(),
  objective: z.string().optional(),
  status: z.enum([
    "pending",
    "running",
    "completed",
    "waiting",
    "failed",
    "cancelled",
  ]),
  tasks: z
    .array(
      z.object({
        id: z.string(),
        role: z.string(),
        model: z.string().optional(),
        status: z.string().optional(),
        pendingAction: z
          .array(z.object({ callId: z.string(), tool: z.string() }))
          .optional(),
        geospatialMaps: z
          .array(
            z.object({
              toolCallId: z.string(),
              map: earthChangeMapSchema,
            }),
          )
          .max(1)
          .optional(),
      }),
    )
    .max(8),
});
function readWorkflowResult(result: unknown) {
  if (typeof result !== "string") return null;
  try {
    const parsed = workflowResult.safeParse(JSON.parse(asText(result)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export function readDelegatedEarthMaps(result: unknown) {
  return (
    readWorkflowResult(result)?.tasks.flatMap((task) =>
      task.role === "geospatial" ? (task.geospatialMaps ?? []) : [],
    ) ?? []
  );
}
/** Keep the tools' interactive results and approval controls in the conversation. */
export function DelegatedEarthMapCard({ result }: { result: unknown }) {
  const workflow = useMemo(() => readWorkflowResult(result), [result]);
  const maps =
    workflow?.tasks.flatMap((task) =>
      task.role === "geospatial" ? (task.geospatialMaps ?? []) : [],
    ) ?? [];
  const pendingIds =
    workflow?.status === "waiting"
      ? workflow.tasks.flatMap((task) =>
          (task.pendingAction ?? []).map((action) => action.callId),
        )
      : [];
  return (
    <>
      {pendingIds.length > 0 ? (
        <PendingApprovals toolCallIds={pendingIds} />
      ) : null}
      {maps.map(({ toolCallId, map }) => (
        <InteractiveSurface
          key={toolCallId}
          title="Mapa de cambios del terreno"
        >
          <EarthChangeMap data={map} />
        </InteractiveSurface>
      ))}
    </>
  );
}

const workflowParameters = z.object({
  objective: z.string().optional(),
  workflowId: z.string().optional(),
  tasks: z.array(z.unknown()).optional(),
});
export function EarthChangeMapTool() {
  useRenderTool({
    name: EARTH_AREA_CALL,
    parameters: earthAreaInput,
    render: ({ result, toolCallId }) => (
      <EarthMapCard key={toolCallId} result={result} />
    ),
  });
  useRenderTool({
    name: "run_multi_agent_workflow",
    parameters: workflowParameters,
    render: ({ result }) => <DelegatedEarthMapCard result={result} />,
  });
  useRenderTool({
    name: "research_public_question",
    parameters: workflowParameters,
    render: ({ result }) => <DelegatedEarthMapCard result={result} />,
  });
  useRenderTool({
    name: "resume_multi_agent_workflow",
    parameters: workflowParameters,
    render: ({ result }) => <DelegatedEarthMapCard result={result} />,
  });
  useRenderTool({
    name: "get_multi_agent_workflow",
    parameters: workflowParameters,
    render: ({ result }) => <DelegatedEarthMapCard result={result} />,
  });
  return null;
}
