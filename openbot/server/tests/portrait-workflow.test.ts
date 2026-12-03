import { expect, test } from "bun:test";
import { avatarChargeQuestion } from "@openbot/shared/avatar-charge";
import { newWorkflow } from "../src/openduet/multiagent/store";
import { routeDelegation } from "../src/openduet/multiagent/delegation";
import {
  portraitPlan,
  portraitTool,
  portraitStage,
  quotedPortrait,
  matchesPortraitCharge,
} from "../src/openduet/multiagent/portrait-plan";
import {
  runPortrait,
  pricedPortraitTool,
} from "../src/openduet/multiagent/portrait-runner";
import {
  portraitSource,
  portraitVerdict,
  checkPortraitDimensions,
} from "../src/openduet/multiagent/portrait-audit";
import type { ToolCall } from "../src/openduet/multiagent/contracts";
const prompt = "Crea una imagen 4K del avatar adjunto, de cuerpo completo.";
const attachment = "00000000-0000-4000-8000-000000000001",
  media = "00000000-0000-4000-8000-000000000002";
const job = "00000000-0000-4000-8000-000000000003",
  url = "https://d8j0ntlcm91z4.cloudfront.net/test.png";
const scope = { ownerId: "test", botId: "openduet", threadId: "test" };
test("el Animador recupera el adjunto y espera la confirmación privada antes de entregar la referencia", async () => {
  const run = newWorkflow(scope, "test", portraitPlan(prompt)!);
  const reference = run.tasks[0]!;
  let uploaded = false,
    confirmed = false;
  const checks: (string | undefined)[] = [];
  const database = {
    select: (fields: Record<string, unknown>) => {
      const query = {
        from: () => query,
        innerJoin: () => query,
        where: () => query,
        orderBy: () => query,
        limit: async () => {
          if ("id" in fields) return [{ id: attachment, name: "avatar.png" }];
          if ("bytes" in fields)
            return [
              {
                bytes: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
                mime: "image/png",
              },
            ];
          const mediaId = checks.shift();
          return mediaId ? [{ media: mediaId }] : [];
        },
      };
      return query;
    },
  };
  const execute = () => {
    checks.push(confirmed ? media : undefined, uploaded ? media : undefined);
    return runPortrait(
      {
        workflowId: run.id,
        task: reference,
        dependencies: [],
        checkpoint: async (ck) => {
          reference.checkpoint = ck;
        },
        signal: new AbortController().signal,
      },
      {
        scope,
        database,
        plugins: {
          callTool: () => {
            throw Error("unexpected dispatch");
          },
        },
      } as never,
      { get: async () => run },
      async () => {
        throw Error("unexpected model call");
      },
    );
  };
  await expect(execute()).rejects.toThrow("Approval required");
  const first = reference.checkpoint!.calls.at(-1)!;
  expect(first.name).toEndWith("__media_upload");
  first.state = "completed";
  first.result = "uploaded";
  uploaded = true;
  await expect(execute()).rejects.toThrow("Approval required");
  const second = reference.checkpoint!.calls.at(-1)!;
  expect(second.name).toEndWith("__media_confirm");
  second.state = "completed";
  second.result = "confirmed";
  confirmed = true;
  const outcome = await execute();
  expect(outcome.evidence.join(" ")).toContain(media);
  expect(await execute()).toEqual(outcome);
  expect(
    reference.checkpoint!.calls.filter((c) =>
      c.name.endsWith("__media_upload"),
    ),
  ).toHaveLength(1);
});
function fixture(objective = prompt, confirmed: string | undefined = media) {
  const run = newWorkflow(scope, "test", portraitPlan(objective)!);
  const [reference, artist, auditor] = run.tasks;
  reference!.status = "completed";
  reference!.checkpoint = {
    input: [],
    steps: 0,
    calls: [
      {
        id: "ref",
        name: "avatar_reference",
        args: { attachmentId: attachment },
        state: "completed",
        result: media,
      },
    ],
  };
  const operations: {
    ref: string;
    args: { params?: string };
    avatarCharge?: {
      kind: "portrait";
      credits: number;
      ref: string;
      digest: string;
    };
  }[] = [];
  const services = {
    scope,
    database: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => (confirmed ? [{ media: confirmed }] : []),
            }),
          }),
        }),
      }),
    },
    plugins: {
      callTool: async (input: (typeof operations)[number]) => {
        operations.push(input);
        if (input.ref.endsWith("job_status"))
          return { text: "Job " + job + " — completed\n" + url };
        if (input.avatarCharge)
          return { text: "Submitted 1 job.\n- " + job + '  "avatar"' };
        return {
          text: "Cost preflight for gpt_image_2_6: 1.75 credits (1.75 exact). No job submitted.\nquote_ref quote:test: ...",
        };
      },
    },
  };
  const execute = () =>
    runPortrait(
      {
        workflowId: run.id,
        task: artist!,
        dependencies: [],
        checkpoint: async (ck) => {
          artist!.checkpoint = ck;
        },
        signal: new AbortController().signal,
      },
      services as never,
      { get: async () => run },
      async () => {
        throw Error("unexpected model call");
      },
    );
  const paid = () =>
    pricedPortraitTool({} as never, services as never, artist!);
  return { execute, run, artist: artist!, auditor: auditor!, operations, paid };
}
test("el orquestador asigna el adjunto, la imagen y la auditoría en orden; respeta consultas y otros formatos", () => {
  const tasks = routeDelegation(portraitPlan(prompt)!, prompt).tasks;
  expect(tasks.map((t) => [t.role, portraitStage(t), t.dependsOn])).toEqual([
    ["animador", "reference", []],
    ["artista", "generate", ["portrait_reference"]],
    ["auditor", "audit", ["portrait_generate"]],
  ]);
  expect(
    portraitPlan("Que genere la imagen de mi avatar de cuerpo conpleto a 4K")
      ?.tasks,
  ).toHaveLength(3);
  for (const text of [
    "¿Cuánto me cuesta generar una imagen 4K de mi avatar de cuerpo completo?",
    "No generes nada. " + prompt,
    "No quiero que generes una imagen 4K del avatar de cuerpo completo.",
    "Solo cotiza. " + prompt,
    prompt + " En formato horizontal",
    "Revisa la imagen 4K del avatar de cuerpo completo.",
  ])
    expect(portraitPlan(text)).toBeUndefined();
});
test("primera cotización con el PNG, consentimiento y envío único; el Auditor usa solo el recibo de ese trabajo", async () => {
  const t = fixture();
  for (let i = 0; i < 2; i++)
    await expect(t.execute()).rejects.toThrow("Approval required");
  expect(t.operations).toHaveLength(1);
  const first = quotedPortrait(t.operations[0]!.args.params);
  expect(first.medias).toEqual([{ role: "image_references", value: media }]);
  const pending = t.artist.checkpoint!.calls.find((c) => c.id === "submit")!;
  await expect(
    t
      .paid()
      .execute({ params: JSON.stringify({ ...first, count: 2 }) }, {} as never),
  ).rejects.toThrow("cambió");
  const result = await t.paid().execute(pending.args, {} as never);
  const charge = t.operations[1]!.avatarCharge!;
  expect(matchesPortraitCharge(t.operations[1]!.args.params, charge)).toBe(
    true,
  );
  expect(
    avatarChargeQuestion({
      toolRef: "higgsfield/generate_image",
      target: { avatarCharge: charge },
    }),
  ).toContain("1.75 créditos");
  pending.result = String(result);
  pending.state = "completed";
  const outcome = await t.execute();
  expect(await t.execute()).toEqual(outcome);
  expect(t.operations.map((o) => o.ref)).toEqual([
    "higgsfield/generate_image",
    "higgsfield/generate_image",
    "higgsfield/job_status",
  ]);
  t.artist.status = "completed";
  expect(portraitSource(t.run, t.auditor, media)).toEqual({
    url,
    job,
    credits: 1.75,
  });
  expect(() => portraitSource(t.run, t.auditor, attachment)).toThrow(
    "no coinciden",
  );
  const clone = { ...pending, id: "unexpected" } as ToolCall;
  t.artist.checkpoint!.calls.push(clone);
  expect(() => portraitSource(t.run, t.auditor, media)).toThrow("único recibo");
});
test("sin referencia, con precio superior al tope o envío incierto evita un cargo", async () => {
  const missing = fixture(prompt, "");
  await expect(missing.execute()).rejects.toThrow("confirmación privada");
  expect(missing.operations).toHaveLength(0);
  const over = fixture(prompt + " Hasta 1,50 créditos.");
  await expect(over.execute()).rejects.toThrow("límite");
  expect(over.operations).toHaveLength(1);
  const t = fixture();
  await expect(t.execute()).rejects.toThrow("Approval required");
  t.artist.checkpoint!.calls.find((c) => c.id === "submit")!.state =
    "uncertain";
  await expect(t.execute()).rejects.toThrow("recibo");
  expect(t.operations).toHaveLength(1);
});
test("rechaza dimensiones y revisiones sin evidencia de pies, manos o identidad", () => {
  expect(() => checkPortraitDimensions(Buffer.from("invalid"))).toThrow("2160");
  const ok = {
    sameAvatar: true,
    sameStyle: true,
    fullBody: true,
    bothHands: true,
    bothFeet: true,
    observation: "Se ven ambas manos y ambos pies junto a los mismos rasgos.",
  };
  expect(portraitVerdict(JSON.stringify(ok))).toBe(ok.observation);
  for (const key of [
    "sameAvatar",
    "sameStyle",
    "fullBody",
    "bothHands",
    "bothFeet",
  ])
    expect(() =>
      portraitVerdict(JSON.stringify({ ...ok, [key]: false })),
    ).toThrow("comparación");
});
