import { expect, test } from "bun:test";
import type { AgentInput } from "../src/openduet/multiagent/engine";
import {
  prepareAvatarReference,
  type Services,
} from "../src/openduet/multiagent/avatar-runner";
import {
  creativeImageOrder,
  creativeImageDigest,
  quotedCreativeImage,
  matchesCreativeImageCharge,
} from "../src/openduet/multiagent/creative-image-order";
import {
  creativeImageAttachmentId,
  creativeImageAttachmentUrl,
  samePngPixels,
} from "../src/openduet/multiagent/creative-image-storage";
import { media } from "../src/plugins/blender-export";
import {
  pricedCreativeImageTool,
  runCreativeImage,
} from "../src/openduet/multiagent/creative-image-runner";
import { mediaCheckpoint } from "../src/openduet/multiagent/media-checkpoint";
import { creativeImagePlan } from "../src/openduet/multiagent/creative-image-plan";
import { creativeImageDeliveryCheck } from "../src/openduet/multiagent/creative-image-delivery";
import { creativePlanDigest } from "../src/openduet/multiagent/creative-permission";
import { newWorkflow } from "../src/openduet/multiagent/store";
import { portraitQuote } from "../src/openduet/multiagent/portrait-plan";
import type { TaskState, ToolCall } from "../src/openduet/multiagent/contracts";

const scope = { ownerId: "test", botId: "openduet", threadId: "current" };
const job = "20000000-0000-4000-9000-000000000002";
const ref = "quote:original_9";
const quoted =
  "Cost preflight for gpt_image_2_6: 3.25 credits (3.25 exact). No job submitted.\nquote_ref " +
  ref +
  ": use it.";
const asset = "https://d8j0ntlcm91z4.cloudfront.net/test.png";
test.skipIf(!process.env.OPENDUET_BLENDER_FFMPEG)("reusar un PNG con otra compresión exige igualdad de todos sus píxeles", async () => {
  const ffmpeg=process.env.OPENDUET_BLENDER_FFMPEG!;
  const encoded = async (color: string, level: number) => (await media(ffmpeg, [
    "-f", "lavfi", "-i", "color=c=" + color + ":size=96x96", "-frames:v", "1",
    "-c:v", "png", "-compression_level", String(level), "-f", "image2pipe", "pipe:1",
  ], 10000)).out;
  const [old, fresh, changed] = await Promise.all([encoded("blue",9), encoded("blue",1), encoded("red",1)]);
  expect(old.equals(fresh)).toBe(false);
  const signal = new AbortController().signal;
  expect(await samePngPixels(old, fresh, signal)).toBe(true);
  expect(await samePngPixels(old, changed, signal)).toBe(false);
}, 30000);
const objective = "Crea una imagen horizontal de un faro al anochecer";
const wrap = (params: unknown) => ({ params: JSON.stringify(params) });
const inputFor = (task: TaskState, workflowId: string): AgentInput => ({
  task,
  workflowId,
  dependencies: [],
  signal: new AbortController().signal,
  checkpoint: async (state) => {
    task.checkpoint = structuredClone(state);
  },
});

test("las imágenes de 1K usan solo los parámetros admitidos por su modelo y conservan el precio ligado", () => {
  const prompt = "Genera una imagen cuadrada de un pequeño robot en 1k";
  for (const model of ["z_image", "nano_banana_2", "nano_banana_2_lite", "seedream_5_0_flash"]) {
    const request = creativeImageOrder(prompt, false, model);
    const params = JSON.parse(JSON.stringify(request));
    expect(params).toEqual({
      model, prompt, count: 1, aspect_ratio: "1:1",
      ...(model === "z_image" ? {} : {resolution:"1k"}),
      ...(model === "nano_banana_2_lite" ? {thinking:"MINIMAL"} : {}),
    });
    const quote = quoted.replace("gpt_image_2_6", model);
    expect(portraitQuote(quote, request.model)).toEqual({ref, credits:3.25});
    expect(() => portraitQuote(quoted, request.model)).toThrow();
    expect(quotedCreativeImage({...params, resolution:"4k", get_cost:true})).toBeUndefined();
    expect(matchesCreativeImageCharge({...params, ref}, {ref, digest:creativeImageDigest(params)})).toBe(true);
    expect(matchesCreativeImageCharge({...params, ref, count:2}, {ref, digest:creativeImageDigest(params)})).toBe(false);
  }
  expect(creativeImageOrder(prompt, true, "z_image").model).toBe("gpt_image_2_6");
  expect(creativeImageOrder("Imagen cuadrada en 4K", false, "z_image").model).toBe("gpt_image_2_6");
  expect(creativeImageOrder("Imagen 3:2", false, "z_image").model).toBe("gpt_image_2_6");
});

test("una cotización guardada conserva el modelo aunque cambie el perfil de velocidad", async () => {
  const run = newWorkflow(scope, "test", creativeImagePlan(objective)!);
  const input = inputFor(run.tasks[0]!, run.id);
  const previousOrder = creativeImageOrder(objective, false, "z_image");
  input.task.checkpoint = {model:{model:"test",effort:"low"},input:[],steps:0,calls:[{
    id:"quote",name:"mcp__higgsfield__generate_image",state:"completed",
    args:wrap({...previousOrder,get_cost:true}),result:quoted.replace("gpt_image_2_6","z_image"),
  }]};
  await expect(runCreativeImage(input, {scope} as Services, {get:async () => run})).rejects.toThrow("Approval required");
  const submit = input.task.checkpoint!.calls.find(c=>c.id==="submit")!;
  expect(JSON.parse(submit.args.params as string)).toEqual(JSON.parse(JSON.stringify(previousOrder)));
});

test("el chat aumenta el razonamiento cuando la persona pide más detalle", () => {
  const prompt = "Genera una imagen cuadrada de una taza azul";
  const model = "nano_banana_2_lite";
  const fast = creativeImageOrder(prompt, false, model);
  const detailedPrompt = prompt + " con más detalle en las texturas";
  expect(creativeImagePlan(detailedPrompt)?.tasks[0]?.objective).toBe(detailedPrompt);
  const detailed = creativeImageOrder(detailedPrompt, false, model);
  expect(fast).toMatchObject({ model, resolution: "1k", thinking: "MINIMAL" });
  expect(detailed).toMatchObject({ model, resolution: "1k", thinking: "HIGH", count: 1, aspect_ratio: "1:1" });
  expect(creativeImageOrder(prompt + ", no necesito más detalle", false, model).thinking).toBe("MINIMAL");
  expect(creativeImageOrder("Generate a highly detailed image of a cup", false, model).thinking).toBe("HIGH");
  expect(quotedCreativeImage({ ...detailed, get_cost: true })).toEqual(detailed);
  const charge = { ref, digest: creativeImageDigest(detailed) };
  expect(matchesCreativeImageCharge({ ...detailed, ref }, charge)).toBe(true);
  expect(matchesCreativeImageCharge({ ...detailed, ref, thinking: "MINIMAL" }, charge)).toBe(false);
});

test("la calidad alta conserva las resoluciones mayores y la cotización exige esos parámetros", () => {
  const prompt = "Genera una imagen horizontal en 4K con alta calidad";
  const detailed = creativeImageOrder(prompt, false, "nano_banana_2_lite");
  expect(detailed).toMatchObject({
    model: "gpt_image_2_6", resolution: "4k", size: "3840x2160", quality: "high", output_format: "png",
  });
  expect(detailed.thinking).toBeUndefined();
  expect(quotedCreativeImage({ ...detailed, get_cost: true })).toEqual(detailed);
  const charge = { ref, digest: creativeImageDigest(detailed) };
  expect(matchesCreativeImageCharge({ ...detailed, ref, quality: undefined }, charge)).toBe(false);
  expect(quotedCreativeImage({ ...detailed, model: "nano_banana_2_lite", get_cost: true })).toBeUndefined();
});

test("el envío de una sola imagen queda ligado al precio y los parámetros originales", async () => {
  const run = newWorkflow(scope, "test", creativeImagePlan(objective)!);
  const input = inputFor(run.tasks[0]!, run.id);
  const calls: { ref: string; args: { params: string }; imageWorkflowId?: string }[] = [];
  const s = {
    scope,
    plugins: {
      callTool: async (c: (typeof calls)[number]) => {
        calls.push(c);
        const params = JSON.parse(c.args.params);
        return {
          text: params.get_cost
            ? quoted.replace("gpt_image_2_6", params.model)
            : "Submitted 1 job.\n- " + job + '  "imagen"',
          isError: false,
        };
      },
    },
  } as unknown as Services;
  const store = { get: async () => run };
  await expect(runCreativeImage(input, s, store)).rejects.toThrow(
    "Approval required",
  );
  await expect(runCreativeImage(input, s, store)).rejects.toThrow(
    "Approval required",
  );
  expect(calls).toHaveLength(1);
  const task = input.task;
  const submission = task.checkpoint!.calls.find((c) => c.id === "submit")!;
  const original = JSON.parse(submission.args.params as string);
  expect(original.aspect_ratio).toBe("16:9");
  expect(original.count).toBe(1);
  expect(original.medias).toBeUndefined();
  const tool = pricedCreativeImageTool({} as never, s, task, run.id);
  await expect(
    tool.execute(wrap({ ...original, prompt: "Cambio después de cotizar" })),
  ).rejects.toThrow("cambió");
  expect(calls).toHaveLength(1);
  submission.result = String(await tool.execute(submission.args));
  submission.state = "completed";
  expect(JSON.parse(calls[1]!.args.params)).toEqual({ ...original, ref });
  expect(calls.map(call => call.imageWorkflowId)).toEqual([run.id, run.id]);
  const checked = { ref, digest: creativeImageDigest(original) };
  expect(matchesCreativeImageCharge(calls[1]!.args.params, checked)).toBe(true);
  expect(
    matchesCreativeImageCharge(
      wrap({ ...original, ref, count: 2 }).params,
      checked,
    ),
  ).toBe(false);
  expect(
    quotedCreativeImage(
      wrap({ ...original, get_cost: true, medias: [] }).params,
    ),
  ).toBeUndefined();
  const attached = creativeImageAttachmentId(scope, run.id);
  const completed: ToolCall[] = [
    {
      id: "result",
      name: "mcp__higgsfield__job_status",
      state: "completed",
      args: { jobId: job },
      result: JSON.stringify({
        job_id: job,
        status: "completed",
        result_url: asset,
      }),
    },
    {
      id: "attachment",
      name: "save_generated_image",
      state: "completed",
      args: { jobId: job },
      result: JSON.stringify({
        attachmentId: attached,
        width: 1200,
        height: 675,
        sha256: "ab".repeat(32),
      }),
    },
  ];
  task.checkpoint!.calls.push(...completed);
  const result = await runCreativeImage(input, s, store);
  expect(result.artifacts).toEqual([creativeImageAttachmentUrl(attached)]);
  expect(await runCreativeImage(input, s, store)).toEqual(result);
  expect(calls).toHaveLength(2);

  expect(creativeImageDeliveryCheck(run, task, result)).toBeUndefined();
  run.creativeRequest = { messageId: "request", planDigest: creativePlanDigest(run) };
  task.checkpoint!.calls.find(call => call.id === "submit")!.resumedFromApprovalWait = true;
  expect(creativeImageDeliveryCheck(run, task, result)?.accepted).toBe(true);
  expect(creativeImageDeliveryCheck(run, task, { ...result, artifacts: [asset] })?.accepted).toBe(false);
  const mismatched = structuredClone(task);
  mismatched.checkpoint!.calls.at(-1)!.args.jobId = crypto.randomUUID();
  expect(creativeImageDeliveryCheck(run, mismatched, result)?.accepted).toBe(false);
  const badShape = structuredClone(task);
  const imageReceipt = badShape.checkpoint!.calls.at(-1)!;
  imageReceipt.result = JSON.stringify({ ...JSON.parse(imageReceipt.result!), width: 675, height: 675 });
  expect(creativeImageDeliveryCheck(run, badShape, result)?.accepted).toBe(false);

  const review = creativeImagePlan("Crea una imagen de un faro y verifica los colores")!;
  const requestedReview = newWorkflow(scope, "test", review, undefined, undefined,
    { messageId: "review", planDigest: creativePlanDigest(review) });
  expect(creativeImageDeliveryCheck(requestedReview, requestedReview.tasks[0]!, result)).toBeUndefined();
});

test("el Animador no toma un adjunto de otro trabajo o de otro usuario", async () => {
  const plan = creativeImagePlan(
    "Crea una animación de un avatar nuevo en el mismo formato del que te compartí",
  )!;
  const run = newWorkflow(scope, "test", plan);
  const artist = run.tasks[0]!;
  const animator = run.tasks[1]!;
  expect(artist.id).toBe("creative_image");
  expect(creativeImageOrder(artist.objective, true).size).toBe("2160x3840");
  const input = inputFor(animator, run.id);
  const other = creativeImageAttachmentId(
    { ...scope, ownerId: "otra persona" },
    run.id,
  );
  input.dependencies = [
    {
      id: artist.id,
      outcome: {
        text: "",
        artifacts: [creativeImageAttachmentUrl(other)],
        evidence: [],
      },
    },
  ];
  await expect(
    prepareAvatarReference(
      input,
      { scope } as Services,
      mediaCheckpoint(input),
      true,
    ),
  ).rejects.toThrow("no entregó");
  expect(
    animator.checkpoint!.calls.some(
      (c) => c.id === "upload" || c.id === "confirm",
    ),
  ).toBe(false);
});
