import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  EARTH_AREA_CALL,
  earthAreaInput,
  earthChangeMapSchema,
} from "@openbot/shared/earth-change-map";
import { useMemo } from "react";
import { z } from "zod";
import { EarthChangeMap } from "@/components/channels/earth-change-map";
import { InteractiveSurface } from "@/components/channels/interactive-surface";
import { ToolLine } from "@/components/channels/tool-line";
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
    <InteractiveSurface title="Mapa de diferencias de AlphaEarth">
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
const workflowStatuses = {
  pending: "En cola",
  running: "En curso",
  completed: "Completado",
  waiting: "En espera",
  failed: "Fallido",
  cancelled: "Cancelado",
};
/** Render observed delegated data directly; this component never invokes an Earth API. */
export function DelegatedEarthMapCard({
  result,
  running = false,
}: {
  result: unknown;
  running?: boolean;
}) {
  const workflow = useMemo(() => readWorkflowResult(result), [result]);
  const maps = useMemo(() => readDelegatedEarthMaps(result), [result]);
  return (
    <>
      <ToolLine
        label="Trabajo multiagente"
        detail={workflow?.objective}
        running={running}
        refused={workflow?.status === "failed"}
      >
        {workflow ? (
          <p>
            {workflowStatuses[workflow.status]} ·{" "}
            <a href="/agents" className="underline">
              Ver actividad de los agentes
            </a>
          </p>
        ) : typeof result === "string" ? (
          <p>{asText(result).slice(0, 800)}</p>
        ) : null}
      </ToolLine>
      {maps.map(({ toolCallId, map }) => (
        <InteractiveSurface
          key={toolCallId}
          title="Mapa de diferencias de AlphaEarth"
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
    render: ({ result, status }) => (
      <DelegatedEarthMapCard
        result={result}
        running={status !== "complete" && result === undefined}
      />
    ),
  });
  useRenderTool({
    name: "resume_multi_agent_workflow",
    parameters: workflowParameters,
    render: ({ result, status }) => (
      <DelegatedEarthMapCard
        result={result}
        running={status !== "complete" && result === undefined}
      />
    ),
  });
  useRenderTool({
    name: "get_multi_agent_workflow",
    parameters: workflowParameters,
    render: ({ result, status }) => (
      <DelegatedEarthMapCard
        result={result}
        running={status !== "complete" && result === undefined}
      />
    ),
  });
  return null;
}
