import { expect, test } from "bun:test";
import { followTurn } from "@/lib/channels/follow-turn";

test("a live media run rejoins after 366 seconds of silence and delivers its next approval", async () => {
  let clock = 0,
    joins = 0,
    approvalVisible = false;
  const waits: number[] = [];
  await followTurn({
    connect: async () => {
      joins++;
      if (joins === 1) clock += 366_439;
      else approvalVisible = true;
    },
    done: () => approvalVisible,
    recover: async () => !approvalVisible,
    stopped: () => false,
    wait: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    retryMs: 1000,
    maxMs: 90_000,
    now: () => clock,
  });
  expect(joins).toBe(2);
  expect(approvalVisible).toBe(true);
  expect(waits).toEqual([1000]);
});

test("a followed mount with no done callback recovers the same ongoing run", async () => {
  let joins = 0;
  await followTurn({
    first: Promise.resolve(),
    connect: async () => {
      joins++;
    },
    recover: async () => joins === 0,
    stopped: () => false,
    wait: async () => {},
    retryMs: 1000,
    maxMs: 90_000,
  });
  expect(joins).toBe(1);
});

test("lost joins have a bounded 1/2/4 second backoff, never an unbounded run retry", async () => {
  let joins = 0;
  const waits: number[] = [];
  await followTurn({
    connect: async () => {
      joins++;
    },
    recover: async () => true,
    done: () => false,
    stopped: () => false,
    wait: async (ms) => {
      waits.push(ms);
    },
    retryMs: 1000,
    maxMs: 90_000,
  });
  expect(joins).toBe(4);
  expect(waits).toEqual([1000, 2000, 4000]);
});

test("a declined recovery after an expired acquisition window does not reconnect", async () => {
  let clock = 0,
    joins = 0;
  await followTurn({
    connect: async () => {
      joins++;
      clock += 180_000;
    },
    recover: async () => false,
    done: () => false,
    stopped: () => false,
    wait: async () => {},
    retryMs: 1000,
    maxMs: 90_000,
    now: () => clock,
  });
  expect(joins).toBe(1);
});

test.each(["during-check", "during-backoff"])(
  "Stop or unmount %s prevents the next connection",
  async (when) => {
    let stopped = false,
      joins = 0;
    await followTurn({
      connect: async () => {
        joins++;
      },
      recover: async () => {
        if (when === "during-check") stopped = true;
        return true;
      },
      stopped: () => stopped,
      wait: async () => {
        stopped = true;
      },
      retryMs: 1000,
      maxMs: 90_000,
    });
    expect(joins).toBe(1);
  },
);
