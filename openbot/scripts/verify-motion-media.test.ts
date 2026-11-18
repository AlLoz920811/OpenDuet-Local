import { describe, expect, test } from "bun:test";
import { assessChatCompletion } from "./verify-motion-delegation";
import {
  assessMediaWorkflow,
  buildMediaPlan,
  buildMediaPrompt,
  makeMediaApi,
  mediaReplyMessage,
  mediaRunError,
  parseMediaOptions,
  selectMediaWorkflow,
  validateMediaConfig,
} from "./verify-motion-media";

const imageId = "ab50deed-1001-4000-a000-000000000001";
const videoId = "ab50deed-1001-4000-a000-000000000002";
function configuration() {
  return validateMediaConfig({
    maxTotalCredits: 15,
    image: {
      model: "image-model-from-catalog",
      prompt: "A synthetic forest clearing, no people or text.",
      maxCredits: 5,
      params: { aspect_ratio: "16:9" },
    },
    video: {
      model: "video-model-from-catalog",
      prompt: "Locked camera, gently moving leaves, no scene changes.",
      maxCredits: 10,
      imageRole: "image",
      params: { duration: 5, audio: false },
    },
  });
}
function fixture() {
  return {
    id: "workflow-1",
    threadId: "thread-1",
    sourceRunId: "run-1",
    status: "completed",
    tasks: [
      {
        id: "imagen",
        role: "artista",
        dependsOn: [],
        status: "completed",
        attempt: 1,
        verdict: { accepted: true },
        outcome: {
          text: "Image completed.",
          artifacts: ["https://example.com/image.png"],
          evidence: [
            `motion-media-result:${JSON.stringify({ kind: "image", jobId: imageId, modelId: "image-model-from-catalog", status: "completed", quotedCredits: 5, outputUrl: "https://example.com/image.png" })}`,
          ],
        },
      },
      {
        id: "video",
        role: "animador",
        dependsOn: ["imagen"],
        status: "completed",
        attempt: 1,
        verdict: { accepted: true },
        outcome: {
          text: "Video completed.",
          artifacts: ["https://example.com/video.mp4"],
          evidence: [
            `motion-media-result:${JSON.stringify({ kind: "video", jobId: videoId, sourceJobId: imageId, modelId: "video-model-from-catalog", status: "completed", quotedCredits: 10, outputUrl: "https://example.com/video.mp4" })}`,
          ],
        },
      },
    ],
    events: ["imagen", "video"].map((taskId) => ({
      type: "agent.started",
      taskId,
      model: "gpt-6.1-terra",
    })),
  };
}
const run = {
  channel: { id: "channel-1", threadId: "thread-1" },
  runId: "run-1",
  output: "unused",
  config: configuration(),
};

describe("motion media authorization boundary", () => {
  test("default has no real-run authorization and requires reviewed config for --run", () => {
    expect(parseMediaOptions([]).run).toBe(false);
    expect(() => parseMediaOptions(["--run"])).toThrow("requires --config");
    expect(() =>
      parseMediaOptions([
        "--run",
        "--config",
        "reviewed.json",
        "--observe",
        "existing",
      ]),
    ).toThrow("cannot be combined");
    expect(() =>
      parseMediaOptions(["--observe", "existing", "--config", "changed.json"]),
    ).toThrow("cannot be combined");
  });

  test("rejects nonlocal API destinations and credential-bearing URLs", () => {
    for (const url of [
      "https://example.com",
      "http://127.0.0.1:3001/path",
      "http://me:secret@localhost:3001",
      "http://localhost:3001?token=secret",
    ]) {
      expect(() => parseMediaOptions(["--url", url])).toThrow("loopback");
    }
    expect(parseMediaOptions(["--url", "http://localhost:3001"]).url).toBe(
      "http://localhost:3001",
    );
  });

  test("observer and prepare modes refuse mutations before fetch", async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls++;
      return Response.json({ ok: true });
    };
    for (const opt of [
      { run: false },
      { run: false, observe: "existing" },
      { run: true, observe: "existing" },
    ]) {
      const api = makeMediaApi(
        { url: "http://127.0.0.1:3001", ...opt },
        fakeFetch,
      );
      await expect(api("/api/channels", {})).rejects.toThrow("GET-only");
    }
    expect(calls).toBe(0);
    await makeMediaApi(
      { url: "http://127.0.0.1:3001", run: false },
      fakeFetch,
    )("/api/multi-agent");
    expect(calls).toBe(1);
  });

  test("a failed POST is sent exactly once, never retried", async () => {
    let calls = 0;
    const api = makeMediaApi(
      { url: "http://127.0.0.1:3001", run: true },
      async () => {
        calls++;
        throw new Error("Transport outcome unknown");
      },
    );
    await expect(api("/api/copilotkit/agent/openduet/run", {})).rejects.toThrow(
      "unknown",
    );
    expect(calls).toBe(1);
  });

  test("configuration forbids variants, presets, external media and sound", () => {
    for (const params of [
      { count: 2 },
      { medias: "other-job" },
      { use_unlim: true },
      { preset_id: "preset" },
      { audio: true },
      { callback_url: "https://example.com" },
    ]) {
      const config = configuration();
      config.video.params = { duration: 5, ...params };
      expect(() => validateMediaConfig(config)).toThrow("Unsupported");
    }
    const config = configuration();
    config.video.params.duration = 60;
    expect(() => validateMediaConfig(config)).toThrow("between 1 and 10");
    config.video.params.duration = 5;
    config.maxTotalCredits = 14;
    expect(() => validateMediaConfig(config)).toThrow("exceed");
  });

  test("prompt preserves normal approvals and quote-before-generate contract", () => {
    const prompt = buildMediaPrompt(configuration());
    for (const fragment of [
      "get_cost:true",
      "get_cost:false",
      "count=1",
      "use_unlim=false",
      "no autoaprobar",
      "sourceJobId",
      "no regeneres tras error/timeout",
      "no reenvíes",
      "STRING JSON",
    ])
      expect(prompt).toContain(fragment);
  });

  test("delegation fits the coordinator's compact argument budget", () => {
    const plan = buildMediaPlan(configuration());
    expect(plan.objective.length).toBeLessThanOrEqual(300);
    expect(plan.tasks).toHaveLength(2);
    for (const task of plan.tasks) {
      expect(task.objective.length).toBeLessThanOrEqual(900);
      expect(task.acceptance.length).toBeLessThanOrEqual(3);
      for (const criterion of task.acceptance)
        expect(criterion.length).toBeLessThanOrEqual(200);
    }
    expect(JSON.stringify(plan).length).toBeLessThan(3500);
    const config = configuration();
    config.image.prompt = "x".repeat(1400);
    expect(() => buildMediaPlan(config)).toThrow("compact delegation budget");
  });
});

describe("motion media evidence", () => {
  test("RUN_ERROR without workflow is terminal and later real resume supersedes it", () => {
    const failed = [
      { type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" },
      {
        type: "RUN_ERROR",
        threadId: "thread-1",
        runId: "run-1",
        message: "Cannot finish while tool calls are active.",
      },
    ];
    expect(mediaRunError(failed, "thread-1", "run-1")?.message).toContain(
      "tool calls",
    );
    expect(mediaRunError(failed, "another-thread", "run-1")).toBeUndefined();
    expect(
      mediaRunError(
        [
          ...failed,
          { type: "RUN_STARTED", threadId: "thread-1", runId: "resume-1" },
        ],
        "thread-1",
        "run-1",
      ),
    ).toBeUndefined();
    expect(
      mediaRunError(
        [
          {
            type: "RUN_ERROR",
            thread_id: "thread-1",
            run_id: "run-1",
            message: "Failed",
          },
        ],
        "thread-1",
        "run-1",
      )?.runId,
    ).toBe("run-1");
  });
  test("an old blocking reply does not finish a resumed workflow", () => {
    const old = { id: "old", role: "assistant", content: "Approval needed." };
    expect(
      mediaReplyMessage([
        old,
        { role: "user", content: "Resume the same workflow." },
      ]),
    ).toBeUndefined();
    expect(
      mediaReplyMessage([
        old,
        {
          role: "assistant",
          toolCalls: [{ name: "resume_multi_agent_workflow" }],
        },
      ]),
    ).toBeUndefined();
    const done = {
      id: "new",
      role: "assistant",
      content: "Both jobs completed.",
    };
    expect(
      mediaReplyMessage([
        old,
        { role: "user", content: "Resume the same workflow." },
        done,
      ])?.id,
    ).toBe("new");
  });
  test("requires exact tasks, model execution and genuine result reference continuity", () => {
    const assessment = assessMediaWorkflow(fixture(), configuration());
    expect(assessment.ok).toBe(true);
    expect(assessment.jobs.map((job) => job.jobId)).toEqual([imageId, videoId]);
    expect(assessment.providerIndependentlyVerified).toBe(false);
  });

  test("does not accept a proposal, queued media, wrong source, expensive quote or multiple outputs", () => {
    for (const mutate of [
      (workflow: ReturnType<typeof fixture>) => {
        workflow.tasks[0]!.outcome.evidence = ["Planned image, not generated."];
      },
      (workflow: ReturnType<typeof fixture>) => {
        workflow.tasks[0]!.outcome.evidence[0] =
          workflow.tasks[0]!.outcome.evidence[0]!.replace(
            '"status":"completed"',
            '"status":"queued"',
          );
      },
      (workflow: ReturnType<typeof fixture>) => {
        workflow.tasks[1]!.outcome.evidence[0] =
          workflow.tasks[1]!.outcome.evidence[0]!.replace(imageId, videoId);
      },
      (workflow: ReturnType<typeof fixture>) => {
        workflow.tasks[1]!.outcome.evidence[0] =
          workflow.tasks[1]!.outcome.evidence[0]!.replace(
            '"quotedCredits":10',
            '"quotedCredits":99',
          );
      },
      (workflow: ReturnType<typeof fixture>) => {
        workflow.tasks[0]!.outcome.evidence.push(
          workflow.tasks[0]!.outcome.evidence[0]!,
        );
      },
      (workflow: ReturnType<typeof fixture>) => {
        workflow.tasks[1]!.dependsOn = [];
      },
      (workflow: ReturnType<typeof fixture>) => {
        workflow.events = [];
      },
      (workflow: ReturnType<typeof fixture>) => {
        workflow.tasks[0]!.verdict.accepted = false;
      },
    ]) {
      const workflow = fixture();
      mutate(workflow);
      expect(assessMediaWorkflow(workflow, configuration()).ok).toBe(false);
    }
  });

  test("selects sourceRunId; ambiguity never causes automatic new submission", () => {
    const workflow = fixture();
    expect(selectMediaWorkflow([workflow], run)?.id).toBe("workflow-1");
    expect(() =>
      selectMediaWorkflow([workflow, { ...workflow, id: "duplicate" }], run),
    ).toThrow("Multiple");
    expect(
      selectMediaWorkflow([{ ...workflow, threadId: "different" }], run),
    ).toBeUndefined();
  });

  test("accepted tasks without a terminal AGUI response cannot prove whole-run completion", () => {
    expect(assessMediaWorkflow(fixture(), configuration()).ok).toBe(true);
    const message = { id: "reply", role: "assistant", content: "Done." };
    expect(assessChatCompletion([], "thread-1", message).confirmed).toBe(false);
    const events = [
      { type: "RUN_STARTED", threadId: "thread-1", runId: "reply-run" },
      {
        type: "TEXT_MESSAGE_START",
        threadId: "thread-1",
        runId: "reply-run",
        messageId: "reply",
        role: "assistant",
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        threadId: "thread-1",
        runId: "reply-run",
        messageId: "reply",
        delta: "Done.",
      },
      {
        type: "TEXT_MESSAGE_END",
        threadId: "thread-1",
        runId: "reply-run",
        messageId: "reply",
      },
      { type: "RUN_FINISHED", threadId: "thread-1", runId: "reply-run" },
    ];
    expect(assessChatCompletion(events, "thread-1", message).confirmed).toBe(
      true,
    );
    expect(
      assessChatCompletion(events, "thread-1", { ...message, content: "Don" })
        .confirmed,
    ).toBe(false);
  });
});
