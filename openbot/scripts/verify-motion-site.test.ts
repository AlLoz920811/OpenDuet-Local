import { describe, expect, test } from "bun:test";
import {
  makeMediaApi,
  mediaRunError,
  parseMediaOptions,
} from "./verify-motion-media";
import {
  applySiteModelAmendment,
  assessProductionUpstream,
  assessSiteWorkflow,
  buildSitePlan,
  buildSitePrompt,
  selectSiteWorkflow,
  validateSiteConfig,
} from "./verify-motion-site";

function productionConfig() {
  return validateSiteConfig({
    phase: "production",
    workspace: "PROJECTS/motion-demo",
    briefPath: "PROJECTS/motion-demo/brief.json",
    handoffPath: "PROJECTS/motion-demo/PRODUCTION-HANDOFF.md",
    previewUrl: "http://localhost:4175/",
    maxVideoCredits: 0,
    upstreamWorkflowId: "ed64476b-b29f-4a5f-8ee5-54bdff1c6e42",
    rejectedJobId: "0e47f543-cccc-4f2d-854e-9c4990afc6e9",
  });
}
function productionFixture() {
  const cfg = productionConfig();
  const flow = fixture();
  flow.id = "production-workflow";
  flow.sourceRunId = "production-run";
  flow.tasks = buildSitePlan(cfg).tasks.map((task) => ({
    ...flow.tasks.find((item) => item.id === task.id)!,
    ...task,
  }));
  changeRecord(flow, 0, (record) => {
    delete (record as Partial<ResultRecord>).video;
    Object.assign(record, {
      newGenerations: 0,
      upstreamWorkflowId: cfg.upstreamWorkflowId,
      rejectedJobId: cfg.rejectedJobId,
      editorial: {
        forwardPath: `${cfg.workspace}/videos/editorial.mp4`,
        forwardSha256: "a".repeat(64),
        reversePath: `${cfg.workspace}/videos/editorial-reverse.mp4`,
        reverseSha256: "b".repeat(64),
        scriptPath: `${cfg.workspace}/scripts/editorial.py`,
        reportPath: `${cfg.workspace}/editorial-qa.json`,
        method: "whip_pan_with_concealed_cut",
      },
    });
  });
  changeRecord(flow, 3, (record) =>
    Object.assign(record, {
      autoplayPassed: true,
      reversePassed: true,
      screenshots: [
        { ref: "screenshot-call-desktop", viewport: "desktop" },
        { ref: "screenshot-call-compact", viewport: "compact" },
      ],
    }),
  );
  changeRecord(flow, 4, (record) => {
    record.httpRangePassed = true;
    record.auditPath = `${cfg.workspace}/audit.json`;
  });
  flow.tasks[3]!.outcome.artifacts = [];
  flow.tasks[4]!.outcome.artifacts = [
    `${cfg.workspace}/audit.json`,
    `${cfg.workspace}/delivery.json`,
  ];
  return flow;
}

function config() {
  return validateSiteConfig({
    workspace: "PROJECTS/motion-demo",
    briefPath: "PROJECTS/motion-demo/brief.json",
    previewUrl: "http://localhost:4175/",
    maxVideoCredits: 40,
    videoModelId: "seedance_2_5",
  });
}
function fixture() {
  const cfg = config(),
    plan = buildSitePlan(cfg);
  const records = [
    { stage: "director", chapters: 8 },
    {
      stage: "animador",
      manifestPath: `${cfg.workspace}/frames/manifest.json`,
      frames: Array.from({ length: 8 }, (_, i) => ({
        path: `${cfg.workspace}/frames/frame${i + 1}.webp`,
        sha256: String(i + 1).repeat(64),
      })),
      video: {
        jobId: "11111111-2222-4333-8444-555555555555",
        modelId: "seedance_2_5",
        status: "completed",
        quotedCredits: 20,
        outputUrl: "https://example.com/video.mp4",
      },
    },
    { stage: "programador", indexPath: `${cfg.workspace}/index.html` },
    {
      stage: "optimizador",
      reportPath: `${cfg.workspace}/optimization.json`,
      desktopPassed: true,
      mobilePassed: true,
    },
    {
      stage: "auditor",
      verdict: "pass",
      desktopPassed: true,
      mobilePassed: true,
    },
    {
      stage: "publicador",
      indexPath: `${cfg.workspace}/index.html`,
      previewUrl: cfg.previewUrl,
      status: "ready",
    },
  ];
  return {
    id: "workflow-1",
    sourceRunId: "run-1",
    threadId: "thread-1",
    status: "completed",
    tasks: plan.tasks.map((task, i) => ({
      ...task,
      status: "completed",
      pendingAction: [] as { callId: string; tool: string }[],
      uncertainActions: [] as string[],
      verdict: { accepted: true },
      outcome: {
        text: "Verified task output",
        artifacts: [`${cfg.workspace}/evidence.json`],
        evidence: [`motion-site-result:${JSON.stringify(records[i])}`],
      },
    })),
    events: plan.tasks.map((task) => ({
      type: "agent.started",
      taskId: task.id,
      model: "model-from-profile",
    })),
  };
}
type ResultRecord = {
  frames: ({ path: string; sha256: string } | null)[];
  video: Record<string, unknown>;
  [key: string]: unknown;
};
function changeRecord(
  workflow: ReturnType<typeof fixture>,
  index: number,
  change: (record: ResultRecord) => void,
) {
  const evidence = workflow.tasks[index]!.outcome.evidence;
  const record = JSON.parse(evidence[0]!.slice("motion-site-result:".length));
  change(record);
  evidence[0] = `motion-site-result:${JSON.stringify(record)}`;
}

describe("separate production phase without new generation", () => {
  test("production is explicit, zero-cost and bound to local handoff and historical IDs", () => {
    const cfg = productionConfig();
    expect(cfg.phase).toBe("production");
    expect(cfg.maxVideoCredits).toBe(0);
    expect(cfg.videoModelId).toBeUndefined();
    for (const patch of [
      { phase: "unknown" },
      { phase: undefined },
      { maxVideoCredits: 1 },
      { videoModelId: "kling3_0" },
      { handoffPath: "PROJECTS/other/PRODUCTION-HANDOFF.md" },
      { upstreamWorkflowId: "any-run" },
      { rejectedJobId: "any-job" },
    ])
      expect(() => validateSiteConfig({ ...cfg, ...patch })).toThrow();
    expect(config().phase).toBeUndefined();
    expect(() =>
      applySiteModelAmendment(
        cfg,
        {
          runId: "production-run",
          channel: { id: "channel", threadId: "thread" },
        },
        {},
      ),
    ).toThrow("forbids");
  });
  test("five-role compact plan creates one separate local phase and prohibits upstream replay", () => {
    const cfg = productionConfig();
    const plan = buildSitePlan(cfg);
    expect(plan.tasks.map((task) => task.role)).toEqual([
      "animador",
      "programador",
      "optimizador",
      "auditor",
      "publicador",
    ]);
    expect(plan.tasks[0]!.dependsOn).toEqual([]);
    expect(plan.tasks[4]!.dependsOn).toEqual(["auditor"]);
    expect(JSON.stringify(plan).length).toBeLessThan(3600);
    expect(plan.objective).toContain(cfg.upstreamWorkflowId!);
    expect(plan.objective).toContain("Zero new generation/spend");
    expect(buildSitePrompt(cfg)).toContain(
      "conserva el anterior fallido y no lo reanudes",
    );
    expect(plan.tasks[0]!.objective).toContain("originals only");
    expect(plan.tasks[1]!.objective).toContain("HTTP 206");
    expect(plan.tasks[3]!.objective).toContain(
      "do not write or edit project files",
    );
    expect(plan.tasks[4]!.objective).toContain(
      "accepted Auditor dependency as audit.json",
    );
  });
  test("upstream acceptance proves only its Director and never changes historical failure", () => {
    const cfg = productionConfig();
    const upstream = fixture();
    upstream.id = cfg.upstreamWorkflowId!;
    upstream.status = "failed";
    const original = structuredClone(upstream);
    expect(assessProductionUpstream(upstream, cfg).ok).toBe(true);
    expect(upstream).toEqual(original);
    for (const status of ["completed", "running", "cancelled"])
      expect(assessProductionUpstream({ ...upstream, status }, cfg).ok).toBe(
        false,
      );
    upstream.tasks[0]!.verdict.accepted = false;
    expect(assessProductionUpstream(upstream, cfg).ok).toBe(false);
  });
  test("same-chat observer selects only the unique new source run and leaves other phases untouched", () => {
    const cfg = productionConfig();
    const production = productionFixture();
    const upstream = fixture();
    const original = structuredClone([upstream, production]);
    const identity = {
      channel: { id: "channel", threadId: "thread-1" },
      runId: "production-run",
      config: cfg,
    };
    expect(selectSiteWorkflow([upstream, production], identity)?.id).toBe(
      production.id,
    );
    expect(selectSiteWorkflow([upstream], identity)).toBeUndefined();
    expect(() =>
      selectSiteWorkflow(
        [production, { ...production, id: "duplicate" }],
        identity,
      ),
    ).toThrow("Multiple");
    expect([upstream, production]).toEqual(original);
  });
  test("accepted editorial paths and hashes replace the new-generation contract only in production", () => {
    const cfg = productionConfig();
    const flow = productionFixture();
    const result = assessSiteWorkflow(flow, cfg);
    expect(result.ok).toBe(true);
    expect(result.artifactsIndependentlyVerified).toBe(false);
    expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    expect(
      assessSiteWorkflow({ ...flow, id: cfg.upstreamWorkflowId! }, cfg).ok,
    ).toBe(false);
  });
  test("generation claims, substituted history or invalid editorial files are rejected", () => {
    const cfg = productionConfig();
    for (const patch of [
      { newGenerations: 1 },
      { video: { status: "completed" } },
      { upstreamWorkflowId: "other" },
      { rejectedJobId: "other" },
      { editorial: { method: "continuous_3d_flight" } },
    ]) {
      const flow = productionFixture();
      changeRecord(flow, 0, (record) => Object.assign(record, patch));
      expect(assessSiteWorkflow(flow, cfg).ok).toBe(false);
    }
    for (const patch of [
      { forwardPath: "PROJECTS/other/x.mp4" },
      { reversePath: "PROJECTS/motion-demo/../x.mp4" },
      { forwardSha256: "not-a-hash" },
      { reverseSha256: "a".repeat(64) },
      { reportPath: "https://example.com/qa" },
    ]) {
      const flow = productionFixture();
      changeRecord(flow, 0, (record) =>
        Object.assign(record.editorial as object, patch),
      );
      expect(assessSiteWorkflow(flow, cfg).ok).toBe(false);
    }
  });
  test("production still requires accepted real browser/reverse/autoplay and Range delivery evidence", () => {
    const cfg = productionConfig();
    for (const patch of [
      { autoplayPassed: false },
      { reversePassed: false },
      { mobilePassed: false },
      { screenshots: [] },
    ]) {
      const flow = productionFixture();
      changeRecord(flow, 3, (record) => Object.assign(record, patch));
      expect(assessSiteWorkflow(flow, cfg).ok).toBe(false);
    }
    const flow = productionFixture();
    changeRecord(flow, 4, (record) => {
      record.httpRangePassed = false;
    });
    expect(assessSiteWorkflow(flow, cfg).ok).toBe(false);
  });
});

describe("local motion site harness scope", () => {
  test("requires exact project folder and local URL", () => {
    expect(config().previewUrl).toBe("http://localhost:4175/");
    for (const patch of [
      { workspace: "PROJECTS" },
      { workspace: "/workspace/PROJECTS/demo" },
      { workspace: "PROJECTS/../other" },
      { briefPath: "PROJECTS/other/brief.json" },
      { briefPath: "PROJECTS/motion-demo/../secret.json" },
      { previewUrl: "https://public.example/" },
      { previewUrl: "http://name:secret@localhost:4175/" },
      { previewUrl: "http://localhost:4175/?token=secret" },
      { apiKey: "not-allowed" },
      { maxVideoCredits: 41 },
      { maxVideoCredits: -1 },
      { maxVideoCredits: undefined },
      { videoModelId: undefined },
      { videoModelId: "unreviewed-video" },
      { videoModelId: "kling3_0;run" },
    ])
      expect(() => validateSiteConfig({ ...config(), ...patch })).toThrow();
  });
  test("uses a compact exact six-role DAG, not copied complete website", () => {
    const plan = buildSitePlan(config());
    expect(plan.tasks.map((task) => task.role)).toEqual([
      "director",
      "animador",
      "programador",
      "optimizador",
      "auditor",
      "publicador",
    ]);
    expect(JSON.stringify(plan).length).toBeLessThan(3600);
    expect(buildSitePrompt(config())).toContain("ONCE");
    expect(plan.tasks.at(-1)?.dependsOn).toEqual(["auditor"]);
    expect(plan.objective).toContain("Max ONE paid video <=40cr");
    const kling = validateSiteConfig({ ...config(), videoModelId: "kling3_0" });
    expect(buildSitePlan(kling).tasks[1]?.objective).toContain("kling3_0");
    expect(buildSitePlan(kling).tasks[1]?.objective).not.toContain(
      "seedance_2_5",
    );
  });
  test("model amendment changes only the expected model for the bound historical run", () => {
    const cfg = config(),
      before = structuredClone(cfg);
    const run = {
      runId: "run-1",
      channel: { id: "channel-1", threadId: "thread-1" },
    };
    const amendment = {
      version: 1,
      initialRunId: run.runId,
      threadId: run.channel.threadId,
      briefPath: cfg.briefPath,
      previousModelId: cfg.videoModelId,
      videoModelId: "kling3_0",
      maxVideoCredits: 40,
      reason: "Reviewed cheaper model; native quote remains required.",
      authorizedAt: "2026-11-12T12:00:00.000Z",
    };
    const applied = applySiteModelAmendment(cfg, run, amendment);
    expect(applied.config).toEqual({ ...cfg, videoModelId: "kling3_0" });
    expect(applied.amendment).toEqual(amendment);
    expect(cfg).toEqual(before);
    for (const patch of [
      { initialRunId: "other-run" },
      { threadId: "other-thread" },
      { briefPath: "PROJECTS/other/brief.json" },
      { maxVideoCredits: 41 },
      { maxVideoCredits: 20 },
      { previousModelId: "minimax_h3" },
      { videoModelId: "unapproved" },
      { videoModelId: "seedance_2_5" },
      { reason: "" },
      { authorizedAt: "unknown" },
      { grants: ["write"] },
    ])
      expect(() =>
        applySiteModelAmendment(cfg, run, { ...amendment, ...patch }),
      ).toThrow();
  });
  test("run is explicit and observation cannot write", async () => {
    expect(parseMediaOptions([]).run).toBe(false);
    expect(() => parseMediaOptions(["--run"])).toThrow();
    expect(() =>
      parseMediaOptions(["--run", "--observe", "somewhere"]),
    ).toThrow();
    const requests: string[] = [];
    const api = makeMediaApi(
      { url: "http://localhost:3001", run: false, observe: "existing" },
      async (_url, init) => {
        requests.push(init?.method ?? "GET");
        return Response.json({ runs: [] });
      },
    );
    await api("/api/multi-agent");
    await expect(api("/api/copilotkit/agent/openduet/run", {})).rejects.toThrow(
      "GET-only",
    );
    expect(requests).toEqual(["GET"]);
  });
  test("source run identity must match; only an unambiguous legacy record may omit it", () => {
    const flow = fixture(),
      identity = {
        channel: { id: "channel-1", threadId: "thread-1" },
        runId: "run-1",
      };
    expect(selectSiteWorkflow([flow], identity)?.id).toBe(flow.id);
    expect(
      selectSiteWorkflow([{ ...flow, sourceRunId: "other-run" }], identity),
    ).toBeUndefined();
    expect(
      selectSiteWorkflow([{ ...flow, sourceRunId: "" }], identity)?.id,
    ).toBe(flow.id);
    expect(() =>
      selectSiteWorkflow([flow, { ...flow, id: "duplicate" }], identity),
    ).toThrow("Multiple");
    expect(() =>
      selectSiteWorkflow(
        [flow, { ...flow, id: "unrelated", sourceRunId: "other-run" }],
        identity,
      ),
    ).toThrow("Multiple");
  });
  test("run error before workflow creation terminates observation", () => {
    expect(
      mediaRunError(
        [
          { type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" },
          {
            type: "RUN_ERROR",
            threadId: "thread-1",
            runId: "run-1",
            message: "Tool arguments truncated",
          },
        ],
        "thread-1",
        "run-1",
      )?.type,
    ).toBe("RUN_ERROR");
  });
});

describe("site outcome evidence", () => {
  test("valid accepted evidence stays explicitly distinct from independent verification", () => {
    const result = assessSiteWorkflow(fixture(), config());
    expect(result.ok).toBe(true);
    expect(result.artifactsIndependentlyVerified).toBe(false);
    expect(result.evidenceSource).toBe("accepted-task-outcomes");
  });
  test("even another reviewed model fails unless it exactly matches the selected configuration", () => {
    const flow = fixture();
    changeRecord(flow, 1, (record) => {
      record.video.modelId = "kling3_0";
    });
    expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    const kling = validateSiteConfig({ ...config(), videoModelId: "kling3_0" });
    expect(assessSiteWorkflow(flow, kling).ok).toBe(true);
    changeRecord(flow, 1, (record) => {
      record.video.modelId = "minimax_h3";
    });
    expect(assessSiteWorkflow(flow, kling).ok).toBe(false);
  });
  test("only Director accepts the exact legacy first text line without changing stored evidence", () => {
    const flow = fixture();
    flow.tasks[0]!.outcome.evidence = [
      "Read the source brief and frame manifest.",
    ];
    flow.tasks[0]!.outcome.text =
      '{"stage":"director","chapters":8}\nObserved chapter plan.';
    const before = JSON.stringify(flow);
    const assessment = assessSiteWorkflow(flow, config());
    expect(assessment.ok).toBe(true);
    expect(assessment.legacyDirectorFirstLineUsed).toBe(true);
    expect(JSON.stringify(flow)).toBe(before);
    flow.tasks[0]!.verdict.accepted = false;
    expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
  });
  test("legacy compatibility rejects extra fields, wrong chapters, later lines and other roles", () => {
    for (const text of [
      '{"stage":"director","chapters":7}',
      '{"stage":"director","chapters":8,"approved":true}',
      'Plan:\n{"stage":"director","chapters":8}',
      '{"stage":"animador","chapters":8}',
    ]) {
      const flow = fixture();
      flow.tasks[0]!.outcome.evidence = [];
      flow.tasks[0]!.outcome.text = text;
      expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    }
    for (let i = 1; i < 6; i++) {
      const flow = fixture(),
        outcome = flow.tasks[i]!.outcome;
      outcome.text = outcome.evidence[0]!.slice("motion-site-result:".length);
      outcome.evidence = [];
      expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    }
  });
  test("two records or conflicting marker/text records remain rejected", () => {
    for (const text of [
      '{"stage":"director","chapters":8}',
      '{"stage":"director","chapters":7}',
    ]) {
      const flow = fixture();
      flow.tasks[0]!.outcome.text = text;
      expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    }
    const flow = fixture();
    flow.tasks[0]!.outcome.evidence.push(flow.tasks[0]!.outcome.evidence[0]!);
    expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
  });
  test("duplicate hashes, missing raster, traversal and malformed frames fail", () => {
    for (const mutate of [
      (r: ResultRecord) => {
        r.frames[1]!.sha256 = r.frames[0]!.sha256;
      },
      (r: ResultRecord) => {
        r.frames.pop();
      },
      (r: ResultRecord) => {
        r.frames[0]!.path = "PROJECTS/motion-demo/../secret.png";
      },
      (r: ResultRecord) => {
        r.frames[0] = null;
      },
      (r: ResultRecord) => {
        r.frames[0]!.path = "https://example.com/frame.png";
      },
    ]) {
      const flow = fixture();
      changeRecord(flow, 1, mutate);
      expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    }
  });
  test("requires accepted terminal tasks, exact dependencies and model execution", () => {
    for (const mutate of [
      (w: ReturnType<typeof fixture>) => {
        w.tasks[2].status = "waiting";
      },
      (w: ReturnType<typeof fixture>) => {
        w.tasks[4].verdict.accepted = false;
      },
      (w: ReturnType<typeof fixture>) => {
        w.tasks[5].dependsOn = ["programador"];
      },
      (w: ReturnType<typeof fixture>) => {
        w.events.pop();
      },
      (w: ReturnType<typeof fixture>) => {
        w.tasks[1].uncertainActions = ["call-1"];
      },
      (w: ReturnType<typeof fixture>) => {
        w.tasks[1].pendingAction = [{ callId: "call-1", tool: "write" }];
      },
    ]) {
      const flow = fixture();
      mutate(flow);
      expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    }
  });
  test("desktop-only audit, different served entry and wrong URL are not completion", () => {
    for (const [i, mutate] of [
      [
        4,
        (r: ResultRecord) => {
          r.mobilePassed = false;
        },
      ],
      [
        4,
        (r: ResultRecord) => {
          r.verdict = "pending";
        },
      ],
      [
        5,
        (r: ResultRecord) => {
          r.indexPath = "PROJECTS/motion-demo/other/index.html";
        },
      ],
      [
        5,
        (r: ResultRecord) => {
          r.previewUrl = "https://public.example/";
        },
      ],
    ] as const) {
      const flow = fixture();
      changeRecord(flow, i, mutate);
      expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    }
  });
  test("pending video, missing job, unquoted or over-cap job is not a completed film", () => {
    for (const mutate of [
      (r: ResultRecord) => {
        r.video.status = "running";
      },
      (r: ResultRecord) => {
        r.video.jobId = undefined;
      },
      (r: ResultRecord) => {
        r.video.quotedCredits = undefined;
      },
      (r: ResultRecord) => {
        r.video.quotedCredits = 41;
      },
      (r: ResultRecord) => {
        r.video.modelId = "unapproved-model";
      },
    ]) {
      const flow = fixture();
      changeRecord(flow, 1, mutate);
      expect(assessSiteWorkflow(flow, config()).ok).toBe(false);
    }
  });
});
