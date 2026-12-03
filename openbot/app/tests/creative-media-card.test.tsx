import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ToolInvocation } from "../src/components/channels/tool-invocation";
import { settleReactWork } from "./settle-react-work";
import { imageAcknowledgements, imageDeliveryText } from "../src/components/channels/image-delivery";
import type { TranscriptItem } from "../src/components/channels/tool-activity";
import {chatServiceLanguage, chatToolAction} from "../src/lib/plugins/chat-activity";

test("submission copy follows only its own turn's verified jobs and uses neutral tool names", () => {
  const words = "Listo, ya se está generando la imagen del osito.";
  const items: TranscriptItem[] = [
    {id:"call", kind:"tool", toolCall:{type:"function", id:"call", function:{name:"generate_image",arguments:"{}"}}},
    {id:"ack",kind:"text",role:"assistant",text:words},
    {id:"photo",kind:"attachments",attachments:[]},
    {id:"other",kind:"text",role:"assistant",text:words},
  ];
  const replies = imageAcknowledgements(items, new Map([["call",{kind:"image",assets:[{id:"job"}]}]]));
  expect([...replies.keys()]).toEqual(["ack"]);
  expect(imageDeliveryText([{id:"job"}])).toBeUndefined();
  expect(imageDeliveryText([{url:"/result"},undefined])).toBeUndefined();
  expect(imageDeliveryText([{url:"/result"}])).toBe("Terminé de generar la imagen");
  expect(imageDeliveryText([{failed:true}])).toContain("No pude");
  expect(chatToolAction("mcp__higgsfield__get_preferences")).toContain("preferencias");
  expect(chatServiceLanguage("Usaré `higgsfield/generate_image` y mcp__higgsfield__get_preferences.")).not.toMatch(/higgsfield/i);
});

test("the saved lighthouse reply follows the original job from submission to delivery", () => {
  const message = "Ya envié a generar la acuarela del faro blanco con techo rojo al amanecer, olas turquesas y dos gaviotas.\n\nLa verás aquí en cuanto esté lista.";
  const call: TranscriptItem = {kind:"tool",id:"image-call",toolCall:{type:"function",id:"image-call",function:{name:"generate_image",arguments:"{}"}}};
  const reply = (text: string): TranscriptItem => ({kind:"text",role:"assistant",id:"reply",text});
  const cards = new Map([["image-call",{kind:"image" as const,assets:[{id:"lighthouse"}]}]]);
  const bound = imageAcknowledgements([call,reply(message)],cards).get("reply");
  expect(bound).toEqual([{call:"image-call",assets:[{id:"lighthouse"}]}]);
  expect(imageDeliveryText(bound![0]!.assets) ?? message).toBe(message);
  expect(imageDeliveryText([{id:"lighthouse",url:"/image.png"}])).toBe("Terminé de generar la imagen");
  expect(imageAcknowledgements([call,reply(message + "\n\nEl pie de foto que pediste es «Primera luz».")],cards).size).toBe(0);
  expect(imageAcknowledgements([reply(message)],cards).size).toBe(0);
});

const original = global.fetch;
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  global.fetch = original;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

test("a queued export keeps its tool active until the same card can play the video", async () => {
  let status = { status: "rendering", completedFrames: 3, totalFrames: 12 };
  global.fetch = (async () => Response.json(status)) as unknown as typeof fetch;
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const url = "/api/blender/exports/example/recorded";
  const view = render(
    <QueryClientProvider client={query}>
      <ToolInvocation
        name="mcp__blender-local__render_animation"
        role="tecnico_render"
        state="completed"
        media={{ kind: "video", assets: [{ statusUrl: url }] }}
      />
    </QueryClientProvider>,
  );
  const frame = view.container.querySelector("figure");
  await waitFor(() =>
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "25",
    ),
  );
  expect(view.getByText("Ok, voy a usar la herramienta «Renderizador de video».").closest('[data-chat-agent="tecnico_render"]')).toBeTruthy();
  status = { ...status, status: "verified", completedFrames: 12 };
  await query.invalidateQueries({ queryKey: ["creative-status", url] });
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Reproducir video" })).toBeTruthy(),
  );
  expect(view.getByText("¡Listo! Terminé de usar la herramienta «Renderizador de video».").closest('[data-chat-agent="tecnico_render"]')).toBeTruthy();
  expect(view.container.querySelector("figure")).toBe(frame);
  query.clear();
});
test("an artist's image replaces the spinner, failure never presents an image", () => {
  const query = new QueryClient();
  const draw = (state: "executing" | "completed" | "failed", url?: string) => (
    <QueryClientProvider client={query}>
      <ToolInvocation
        name="mcp__higgsfield__generate_image"
        state={state}
        role="artista"
        media={{ kind: "image", assets: url ? [{ url }] : [] }}
      />
    </QueryClientProvider>
  );
  const view = render(draw("executing"));
  const frame = view.container.querySelector("figure");
  expect(view.getByText("Ok, voy a usar la herramienta «Generador de imágenes».").closest('[data-chat-agent="artista"]')).toBeTruthy();
  expect(view.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(
    false,
  );
  view.rerender(draw("completed", "https://cdn.example/result.png"));
  expect(
    view.getByRole("img", { name: "Imagen generada" }).getAttribute("src"),
  ).toEndWith("/result.png");
  expect(view.container.querySelector("figure")).toBe(frame);
  view.rerender(draw("failed"));
  expect(view.getByText("La generación falló")).toBeTruthy();
  expect(view.queryByRole("img")).toBeNull();
  query.clear();
});
