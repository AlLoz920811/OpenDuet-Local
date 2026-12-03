import { describe, expect, test } from "bun:test";
import {
  creativeImagePlan,
  creativeMessageHasImage,
  creativeVideoSeconds,
  directImageRequest,
} from "../src/openduet/multiagent/creative-image-plan";
import { isAvatarTask } from "../src/openduet/multiagent/avatar-plan";
import { routeDelegation } from "../src/openduet/multiagent/delegation";

describe("selección de una generación creativa desde el chat", () => {
  test("el Artista recibe la descripción original y una única tarea", () => {
    const text = "Genera una imagen de un faro bajo la lluvia";
    const plan = creativeImagePlan(text)!;
    expect(plan.objective).toBe(text);
    expect(routeDelegation(plan, text).tasks).toMatchObject([
      { id: "creative_image", role: "artista", objective: text, dependsOn: [] },
    ]);
  });
  test("una solicitud explícita a Motion Creative puede llegar al Animador", () => {
    for (const team of ["a Motion Creative", "al equipo Motion Creative", "al equipo creativo"]) {
      const request =
        `Delega ${team} la creación de un video de 3 segundos de mi avatar sonriendo y saludando.`;
      expect(creativeImagePlan(request, { hasImage: true })?.tasks).toMatchObject([
        { id: "avatar", role: "animador", objective: request },
      ]);
    }

    expect(
      creativeImagePlan(
        "Delega a Motion Creative la creación de un video de 3 segundos de mi avatar sonriendo y saludando, pero antes de generar espera mi aprobación.",
        { hasImage: true },
      ),
    ).toBeUndefined();
  });
  test("el mismo formato del avatar se crea desde texto y se entrega al Animador", () => {
    const text =
      "ok aplica ese cambio y genera una animacion de un avatar indio en el mismo formato del que te conparti";
    const plan = creativeImagePlan(text)!;
    expect(plan.objective).toBe(text);
    expect(plan.tasks.map((t) => [t.id, t.role, t.dependsOn])).toEqual([
      ["creative_image", "artista", []],
      ["avatar", "animador", ["creative_image"]],
    ]);
    expect(isAvatarTask(plan.tasks[1]!)).toBe(true);
    expect(plan.tasks[1]!.objective).toContain("1080p");
    expect(plan.tasks[1]!.objective).toContain("parpadea");
    expect(routeDelegation(plan, text).tasks.map((t) => t.role)).toEqual([
      "artista",
      "animador",
    ]);
    expect(
      creativeImagePlan(text, { hasImage: true })?.tasks.map((t) => t.id),
    ).toEqual(["avatar"]);
  });
  test("la imagen enviada es suficiente para animar el archivo", () => {
    const text = "Anima esta imagen con una panorámica de izquierda a derecha";
    expect(creativeImagePlan(text, { hasImage: true })?.tasks).toMatchObject([
      {
        id: "creative_video",
        role: "animador",
        objective: text,
        dependsOn: [],
      },
    ]);
    expect(
      creativeMessageHasImage([
        { type: "text", text },
        { type: "image", source: { type: "url", value: "attachment://a" } },
      ]),
    ).toBe(true);
    expect(
      creativeMessageHasImage([{ type: "binary", mimeType: "image/png" }]),
    ).toBe(true);
    expect(
      creativeMessageHasImage([
        { type: "document", mimeType: "application/pdf" },
      ]),
    ).toBe(false);
  });
  test("mencionar un video futuro no autoriza generarlo", () => {
    for (const request of [
      "Crea una imagen para la miniatura de un video",
      "Genera una imagen para animarla cuando te lo pida",
      "Crea una imagen de una cámara de video",
    ])
      expect(creativeImagePlan(request)?.tasks.map((t) => t.id)).toEqual([
        "creative_image",
      ]);
  });
  test("una sola imagen con estilo de animación se distingue de un video solicitado", () => {
    const text = "Genera una sola imagen cuadrada de un robot, estilo de animación 3D";
    expect(directImageRequest(text)).toBe(true);
    expect(creativeImagePlan(text)?.tasks.map(t => t.role)).toEqual(["artista"]);
    expect(creativeImagePlan("Genera una sola imagen de un robot y un solo video vertical de 10 segundos")?.tasks.map(t => t.role)).toEqual(["artista", "animador"]);
    expect(creativeImagePlan("Genera un solo video horizontal")?.tasks).toBeUndefined();
  });
  test("el avatar anterior solo indica el formato del nuevo personaje solicitado", () => {
    const text =
      "Crea una animación de un avatar nuevo de la India en el mismo formato del avatar anterior. Genera primero una imagen 4K vertical de cuerpo completo. Anima esa imagen en un único video vertical 1080p de 10 segundos. Saluda, vuelve a su posición inicial, parpadea, gira a un lado y al otro y regresa al frente.";
    expect(
      creativeImagePlan(text)?.tasks.map((t) => [t.id, t.dependsOn]),
    ).toEqual([
      ["creative_image", []],
      ["avatar", ["creative_image"]],
    ]);
    expect(
      creativeImagePlan(
        "Crea una imagen de un faro y luego anímala en un video",
      )?.tasks.map((t) => t.id),
    ).toEqual(["creative_image", "creative_video"]);
  });
  test("un movimiento genérico conserva la dirección y las dependencias", () => {
    const text =
      "Crea un faro bajo la lluvia y haz un video de 10 segundos acercándonos a él";
    const plan = creativeImagePlan(text)!;
    expect(plan.tasks.map((t) => t.id)).toEqual([
      "creative_image",
      "creative_video",
    ]);
    expect(plan.tasks[1]).toMatchObject({
      objective: text,
      dependsOn: ["creative_image"],
    });
    expect(creativeVideoSeconds(text)).toBe(10);
    expect(creativeVideoSeconds("Anima esta foto durante tres segundos")).toBe(
      3,
    );
    expect(
      creativeVideoSeconds(
        "Genera una animación de tres segundos y mantén el paisaje durante dos segundos",
      ),
    ).toBe(3);
  });
  test("la ruta de retrato de referencia solo se usa con la referencia", () => {
    expect(
      creativeImagePlan(
        "Genera una imagen de un avatar de cuerpo completo en 4K",
      )?.tasks.map((t) => t.id),
    ).toEqual(["creative_image"]);
    expect(
      creativeImagePlan(
        "Genera una imagen de un avatar de cuerpo completo en 4K",
        { hasImage: true },
      )?.tasks.map((t) => t.id),
    ).toEqual(["portrait_reference", "portrait_generate", "portrait_verify"]);
  });
  test("una negación, una pregunta o un formato no admitido no autoriza un trabajo tipado", () => {
    for (const prompt of [
      "No crees una imagen de un faro",
      "Solo cotiza la imagen de un faro",
      "¿Cuánto cuesta el video?",
      "Describe esta imagen",
      "Genera un prompt para crear una imagen",
      "Crea un calendario con una imagen por día",
      "Mi colega escribió «genera un video de 3 segundos de mi avatar sonriendo y saludando».",
      "Estoy leyendo el ejemplo «genera una imagen de mi avatar de cuerpo completo en 4K».",
      "Crea dos imágenes distintas",
      "Crea una imagen de un faro y espera mi aprobación antes de crearla",
      "Crea un video horizontal del faro",
      "Crea un video de 8 segundos de un faro",
      "Crea una animación de 20 segundos",
      "Anima esta imagen con audio",
      "Anima esta foto durante quince segundos",
      "Crea una animación de cinco minutos",
      "Crea un video de 20 segundos de mi avatar en 1080p: 10 segundos de saludo, parpadea, gira y vuelve.",
      "Crea un video de un minuto de un avatar que salude durante 3 segundos y sonría.",
    ])
      expect(creativeImagePlan(prompt)).toBeUndefined();
  });
});
