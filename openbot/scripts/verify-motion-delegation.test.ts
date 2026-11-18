import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  assessChatCompletion,
  assessRecovery,
  assessWorkflow,
  finalReply,
  parseOptions,
  prepareRecoveryObservation,
  recoveryBaseline,
  sanitize,
  shouldFinishObservation,
} from "./verify-motion-delegation";

const ROLES = [
  "auxiliar",
  "director",
  "guionista",
  "artista",
  "programador",
  "auditor",
];
function fixture() {
  return {
    id: "original-workflow",
    threadId: "original-thread",
    sourceRunId: "original-run",
    status: "failed",
    tasks: ROLES.map((role) => ({
      id: role,
      role,
      status: role === "auditor" ? "failed" : "completed",
      attempt: 1,
      ...(role === "auditor"
        ? {}
        : {
            verdict: { accepted: true },
            outcome: {
              text: `${role} preserved`,
              evidence: ["local proposal"],
            },
          }),
    })),
    events: ROLES.map((role) => ({
      at: "2026-11-11T11:00:00Z",
      taskId: role,
      type: "agent.started",
      model: role === "auditor" ? "gpt-6-astra" : "gpt-6.1-sol",
    })),
  };
}
const savedMessages = [
  {
    id: "original-final-reply",
    role: "assistant",
    content: "Auditor failed; five tasks were accepted.",
  },
];
function successfulRecovery() {
  const original = fixture();
  const baseline = recoveryBaseline(
    original,
    "auditor",
    savedMessages,
    "original-output",
  );
  const recovered = structuredClone(original);
  recovered.status = "completed";
  const auditor = recovered.tasks.find((task) => task.role === "auditor");
  if (!auditor) throw new Error("Missing fixture task.");
  auditor.status = "completed";
  auditor.attempt = 2;
  auditor.verdict = { accepted: true };
  recovered.events.push(
    {
      at: "2026-11-11T11:10:00Z",
      taskId: "auditor",
      type: "task.retry_requested",
      model: "gpt-6-astra",
    },
    {
      at: "2026-11-11T11:10:01Z",
      taskId: "auditor",
      type: "agent.started",
      model: "gpt-6-astra",
    },
  );
  return { original, baseline, recovered };
}

describe("observing only an explicit failed-task recovery", () => {
  test("requires observe mode and cannot launch another test", () => {
    expect(() =>
      parseOptions(["--observe", "existing", "--expect-recovery"]),
    ).toThrow();
    expect(() => parseOptions(["--observe"])).toThrow();
    expect(() =>
      parseOptions(["--run", "--expect-recovery", "auditor"]),
    ).toThrow();
    expect(() =>
      parseOptions([
        "--run",
        "--observe",
        "existing",
        "--expect-recovery",
        "auditor",
      ]),
    ).toThrow();
    expect(
      parseOptions(["--observe", "existing", "--expect-recovery", "auditor"])
        .run,
    ).toBe(false);
  });

  test("requires five accepted tasks and a failed target", () => {
    const invalid = fixture();
    invalid.tasks[0].status = "pending";
    expect(() =>
      recoveryBaseline(invalid, "auditor", savedMessages, "out"),
    ).toThrow();
    expect(() =>
      recoveryBaseline(fixture(), "director", savedMessages, "out"),
    ).toThrow();
  });

  test("old failed state is preserved, not a completed recovery", () => {
    const { original, baseline } = successfulRecovery();
    const result = assessRecovery(baseline, original);
    expect(result).toMatchObject({
      ok: false,
      requested: false,
      started: false,
      preserved: true,
    });
  });

  test("accepts same-workflow retry and retains original task data", () => {
    const { baseline, recovered } = successfulRecovery();
    expect(assessRecovery(baseline, recovered)).toMatchObject({
      ok: true,
      requested: true,
      started: true,
      preserved: true,
    });
    expect(assessWorkflow(recovered, "Recovery finished").ok).toBe(true);
  });

  test("an explicit retry and a new agent start are both required", () => {
    const { baseline, recovered } = successfulRecovery();
    recovered.events = recovered.events.filter(
      (event) => event.type !== "task.retry_requested",
    );
    expect(assessRecovery(baseline, recovered).ok).toBe(false);
    recovered.events = recovered.events.slice(
      0,
      baseline.workflow.events.length,
    );
    expect(assessRecovery(baseline, recovered).started).toBe(false);
  });

  test("does not require incrementing attempts when a saved checkpoint resumes", () => {
    const { baseline, recovered } = successfulRecovery();
    recovered.tasks[5].attempt = 1;
    expect(assessRecovery(baseline, recovered).ok).toBe(true);
  });

  test("detects rerunning a completed task even if its final state looks accepted", () => {
    const { baseline, recovered } = successfulRecovery();
    recovered.tasks[0].attempt = 2;
    expect(assessRecovery(baseline, recovered).preserved).toBe(false);
    recovered.tasks[0].attempt = 1;
    recovered.events.push({
      at: "2026-11-11T11:11:00Z",
      taskId: "auxiliar",
      type: "agent.started",
      model: "gpt-6.1-sol",
    });
    expect(assessRecovery(baseline, recovered).preserved).toBe(false);
  });

  test("rejects changed accepted outcomes or historical events", () => {
    const { baseline, recovered } = successfulRecovery();
    if (recovered.tasks[0].outcome) recovered.tasks[0].outcome.text = "Changed";
    expect(assessRecovery(baseline, recovered).ok).toBe(false);
    recovered.events[0].model = "different-model";
    expect(assessRecovery(baseline, recovered).violations).toContain(
      "Original event history changed.",
    );
  });

  test("a new workflow is not recovery of the original one", () => {
    const { baseline, recovered } = successfulRecovery();
    recovered.id = "new-workflow";
    expect(assessRecovery(baseline, recovered).ok).toBe(false);
  });

  test("ignores the old failure reply until a new reply follows resume", () => {
    const baselineIds = savedMessages.map((message) => message.id);
    expect(finalReply(savedMessages, baselineIds)).toBe("");
    const messages = [
      ...savedMessages,
      {
        id: "resume-call",
        role: "assistant",
        toolCalls: [{ name: "resume_multi_agent_workflow" }],
      },
    ];
    expect(finalReply(messages, baselineIds)).toBe("");
    expect(
      finalReply(
        [
          ...messages,
          { id: "new-final", role: "assistant", content: "Recovery completed" },
        ],
        baselineIds,
      ),
    ).toBe("Recovery completed");
  });

  test("terminal workflow without a reply continues until the global deadline", () => {
    const { recovered } = successfulRecovery();
    expect(shouldFinishObservation(recovered, "")).toBe(false);
    expect(
      shouldFinishObservation({ ...recovered, status: "failed" }, ""),
    ).toBe(false);
    expect(shouldFinishObservation(recovered, "New final reply")).toBe(true);
    const failed = { ...recovered, status: "failed" };
    expect(shouldFinishObservation(failed, "Failure reported")).toBe(true);
    expect(assessWorkflow(failed, "Failure reported").ok).toBe(false);
  });

  test("an unsaved late reply from the first retry is not the second retry reply", () => {
    const baselineMessages = [
      ...savedMessages,
      {
        id: "first-retry",
        role: "assistant",
        toolCalls: [{ name: "resume_multi_agent_workflow" }],
      },
    ];
    const baselineIds = baselineMessages.map((message) => message.id);
    const lateMessages = [
      ...baselineMessages,
      {
        id: "late-first-reply",
        role: "assistant",
        content: "First retry failed",
      },
    ];
    expect(finalReply(lateMessages, baselineIds)).toBe("");
    const newMessages = [
      ...lateMessages,
      {
        id: "second-retry",
        role: "assistant",
        toolCalls: [{ name: "resume_multi_agent_workflow" }],
      },
      {
        id: "second-reply",
        role: "assistant",
        content: "Second retry completed",
      },
    ];
    expect(finalReply(newMessages, baselineIds)).toBe("Second retry completed");
  });

  test("second recovery requires events after the failed second attempt baseline", () => {
    const { recovered: failedSecondAttempt } = successfulRecovery();
    failedSecondAttempt.status = "failed";
    failedSecondAttempt.tasks[5].status = "failed";
    delete failedSecondAttempt.tasks[5].verdict;
    const secondBaseline = recoveryBaseline(
      failedSecondAttempt,
      "auditor",
      savedMessages,
      "recovery-one",
    );
    expect(assessRecovery(secondBaseline, failedSecondAttempt)).toMatchObject({
      requested: false,
      started: false,
      ok: false,
    });
    const thirdAttempt = structuredClone(failedSecondAttempt);
    thirdAttempt.status = "completed";
    thirdAttempt.tasks[5].status = "completed";
    thirdAttempt.tasks[5].attempt = 3;
    thirdAttempt.tasks[5].verdict = { accepted: true };
    thirdAttempt.events.push(
      {
        at: "2026-11-11T11:20:00Z",
        taskId: "auditor",
        type: "task.retry_requested",
        model: "gpt-6-astra",
      },
      {
        at: "2026-11-11T11:20:01Z",
        taskId: "auditor",
        type: "agent.started",
        model: "gpt-6-astra",
      },
    );
    expect(assessRecovery(secondBaseline, thirdAttempt)).toMatchObject({
      requested: true,
      started: true,
      ok: true,
      preserved: true,
    });
  });

  test("writes a separate recovery report and preserves the failed originals", async () => {
    const directory = await mkdtemp(join(tmpdir(), "motion-recovery-test-"));
    const checked = resolve(directory);
    if (
      dirname(checked) !== resolve(tmpdir()) ||
      !checked.split(/[\\/]/).at(-1)?.startsWith("motion-recovery-test-")
    )
      throw new Error("Unsafe test cleanup path.");
    try {
      const run = {
        channel: { id: "channel", threadId: "original-thread" },
        runId: "original-run",
        output: directory,
      };
      const summary = JSON.stringify({ ok: false, status: "failed" });
      const workflows = JSON.stringify([fixture()]);
      await writeFile(join(directory, "summary.json"), summary);
      await writeFile(join(directory, "workflows.json"), workflows);
      await writeFile(
        join(directory, "messages.json"),
        JSON.stringify({ messages: savedMessages }),
      );
      await writeFile(
        join(directory, "recovery-message-ids.json"),
        JSON.stringify({
          threadId: "original-thread",
          messageIds: ["late-prior-reply"],
        }),
      );
      await writeFile(
        join(directory, "chat.sse"),
        JSON.stringify({
          joinToken: "synthetic-secret",
          runId: "original-run",
        }),
      );
      const prepared = await prepareRecoveryObservation(
        directory,
        run,
        "auditor",
      );
      expect(prepared.baseline.messageIds).toContain("late-prior-reply");
      expect(prepared.out).not.toBe(directory);
      expect(await readFile(join(directory, "summary.json"), "utf8")).toBe(
        summary,
      );
      expect(await readFile(join(directory, "workflows.json"), "utf8")).toBe(
        workflows,
      );
      expect(
        JSON.parse(
          await readFile(
            join(prepared.out, "baseline", "summary.json"),
            "utf8",
          ),
        ),
      ).toEqual({ ok: false, status: "failed" });
      expect(
        await readFile(join(prepared.out, "baseline", "chat.sse"), "utf8"),
      ).not.toContain("synthetic-secret");
      expect(
        JSON.parse(
          await readFile(join(prepared.out, "recovery-baseline.json"), "utf8"),
        ).workflow.status,
      ).toBe("failed");
    } finally {
      await rm(checked, { recursive: true, force: true });
    }
  });

  test("does not preserve credentials in evidence", () => {
    expect(
      sanitize({
        joinToken: "secret",
        nested: { apiKey: "secret", ordinary: true },
      }),
    ).toEqual({ nested: { ordinary: true } });
  });
});

describe("persisted AG-UI terminal evidence", () => {
  const message = {
    id: "reply",
    role: "assistant",
    content: "Complete answer.",
  };
  const metadata = { runId: "current-run", threadId: "thread" };
  const events = [
    { ...metadata, type: "RUN_STARTED" },
    {
      ...metadata,
      type: "TEXT_MESSAGE_START",
      messageId: "reply",
      role: "assistant",
    },
    {
      ...metadata,
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "reply",
      delta: "Complete ",
    },
    {
      ...metadata,
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "reply",
      delta: "answer.",
    },
    { ...metadata, type: "TEXT_MESSAGE_END", messageId: "reply" },
    { ...metadata, type: "RUN_FINISHED" },
  ];

  test("a persisted fragment or long reply is not completion without event evidence", () => {
    expect(assessChatCompletion(undefined, "thread", message).confirmed).toBe(
      false,
    );
    expect(
      assessChatCompletion(events.slice(0, 4), "thread", message),
    ).toMatchObject({
      confirmed: false,
      fragmentPersisted: true,
      runFinished: false,
    });
  });

  test("TEXT_MESSAGE_END alone does not prove the run ended", () => {
    expect(
      assessChatCompletion(events.slice(0, 5), "thread", message),
    ).toMatchObject({
      confirmed: false,
      textMessageEnded: true,
      runFinished: false,
    });
  });

  test("terminal events from another run or thread cannot close this reply", () => {
    const wrongRun = [
      ...events.slice(0, 5),
      { ...metadata, type: "RUN_FINISHED", runId: "previous-run" },
    ];
    expect(assessChatCompletion(wrongRun, "thread", message).confirmed).toBe(
      false,
    );
    expect(
      assessChatCompletion(events, "other-thread", message).confirmed,
    ).toBe(false);
  });

  test("requires the complete persisted text even after RUN_FINISHED", () => {
    expect(
      assessChatCompletion(events, "thread", {
        ...message,
        content: "Complete ",
      }),
    ).toMatchObject({
      confirmed: false,
      runFinished: true,
      textMessageEnded: true,
      persistedMatchesStream: false,
    });
  });

  test("matching run/text end and exact completed stream prove finality", () => {
    const proof = assessChatCompletion(events, "thread", message);
    expect(proof).toMatchObject({
      confirmed: true,
      runId: "current-run",
      messageId: "reply",
      persistedMatchesStream: true,
      streamChars: 16,
      persistedChars: 16,
    });
    expect("contentSha256" in proof && proof.contentSha256?.length).toBe(64);
  });

  test("an interrupted or errored run is not a verified final reply", () => {
    const interrupted = [
      ...events.slice(0, 5),
      { ...metadata, type: "RUN_FINISHED", outcome: { type: "interrupt" } },
    ];
    expect(assessChatCompletion(interrupted, "thread", message).confirmed).toBe(
      false,
    );
    expect(
      assessChatCompletion(
        [...events, { ...metadata, type: "RUN_ERROR" }],
        "thread",
        message,
      ).confirmed,
    ).toBe(false);
  });
});
