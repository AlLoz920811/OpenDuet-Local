import type { Plan } from "./contracts";

const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const exportPath = new RegExp(
  `/api/blender/exports/(${uuid})/(${uuid})(?:/video\\.mp4)?(?=$|[\\s?#),.;])`,
  "gi",
);

export function exportReferences(text: string) {
  return [...text.matchAll(exportPath)].map((match) => ({
    sceneId: match[1]!,
    jobId: match[2]!,
  }));
}

export function renderRequest(
  text: string,
): "verify_animation" | "render_animation" | undefined {
  const request = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/^prueba de render(?: [a-z])?[.:] */, "")
    .replace(/^[¿¡]/, "")
    .replace(
      /^(?:(?:por favor|ahora|puedes|ayudame a|necesito que|quiero que|please|can you)[, ]+)+/,
      "",
    );
  // Wider creative assignments and externally hosted videos need the ordinary planner.
  if (
    /\b(?:modela|anima|edita|publica|envia|sube|descarga|crea una escena)\b/.test(
      request,
    ) ||
    /https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/i.test(request)
  )
    return;
  if (
    !/\b(?:mp4|videos?|escena|scene|animacion|animation|exportacion|renders?)\b/.test(
      request,
    )
  )
    return;
  if (
    /^(?:verifica|revisa|comprueba|valida|inspecciona|confirma|verify|check|inspect)\w*\s+(?:que|si|whether|if)\s+(?:se puede|puedo|i can)\b/.test(
      request,
    )
  )
    return;
  if (
    /^(?:verifica\w*|revisa\w*|comprueba\w*|comprobar|valida\w*|inspecciona\w*|confirma\w*|verify|inspect|check)\b/.test(
      request,
    )
  )
    return "verify_animation";
  const renderScene =
    /^(?:renderiza\w*|render)\b/.test(request) ||
    (/^(?:exporta\w*|export)\b/.test(request) &&
      /\b(?:escena|scene|animacion|animation|render)\b/.test(request));
  if (
    renderScene &&
    !/\b(?:no|sin|never|without)\b[^.!?\n]{0,40}\b(?:render|export|gener)/.test(
      request,
    )
  )
    return "render_animation";
}

export function renderPlan(
  request: string,
  operation: NonNullable<ReturnType<typeof renderRequest>>,
): Plan {
  const references = exportReferences(request);
  const inputs =
    operation === "verify_animation" && references.length
      ? [
          ...new Map(
            references.map((r) => [r.sceneId + "/" + r.jobId, r]),
          ).values(),
        ]
      : [undefined];
  const tool = "mcp__blender-local__" + operation;
  return {
    objective: request,
    tasks: inputs.map((ref, i) => ({
      id: "render" + (i + 1),
      role: "tecnico_render",
      objective: ref
        ? "Comprueba esta exportación y responde a los criterios del encargo para este video. /api/blender/exports/" +
          ref.sceneId +
          "/" +
          ref.jobId +
          "/video.mp4\n" +
          request.replace(exportPath, "").slice(0, 3500)
        : request,
      acceptance: [
        operation === "verify_animation"
          ? "Comprueba la exportación existente y comunica el resultado solicitado con su recibo de lectura."
          : "Entrega el recibo de la exportación de la escena solicitada.",
      ],
      requiredTools: [tool],
      dependsOn: [],
      ...(ref
        ? {
            checks: [
              {
                kind: "observed_id" as const,
                tool,
                field: "jobId",
                expected: ref.jobId,
              },
            ],
          }
        : {}),
    })),
  };
}
