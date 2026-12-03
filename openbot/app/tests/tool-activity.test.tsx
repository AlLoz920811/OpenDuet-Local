import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { EARTH_AREA_CALL } from "@openbot/shared/earth-change-map";
import {
  groupToolSteps,
  stepDetails,
  ToolActivity,
  type ToolGroup,
  useDrawnTool,
} from "../src/components/channels/tool-activity";

const originalFetch = global.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  global.fetch = (async () =>
    Response.json({
      requests: [],
      questions: [],
    })) as unknown as typeof global.fetch;
});
afterEach(cleanup);
afterAll(() => {
  global.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

function call(
  id: string,
  name: string,
  args: Record<string, unknown> = {},
  result?: string,
): ToolItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
    ...(result === undefined ? {} : { result }),
  };
}

const search = (id = "search", result = '"Results"') =>
  call(id, "mcp__exa__web_search_exa", { query: "top 5 GDP 2025" }, result);
const fetch = (urls: string[], id = "fetch") =>
  call(id, "mcp__exa__web_fetch_exa", { urls }, '"Page text"');
// The names this app draws itself, as CopilotKit's renderer registry would list them.
const drawn = (name: string) =>
  name === "showBarChart" || name === "computer_request_help";
const text = (id: string): VisibleChatItem => ({
  kind: "text",
  id,
  role: "assistant",
  text: "Here is what I found.",
});

test("the geographic map is not hidden inside a folded MCP activity",()=>{
  const map=call("map",EARTH_AREA_CALL);
  const grouped=groupToolSteps([search("before"),map,search("after")],drawn);
  expect(grouped.map(item=>item.id)).toEqual(["before","map","after"]);
  expect(grouped[1]!.kind).toBe("tool");
});

test("adjacent connector calls fold into one row named after the first", () => {
  const items = [
    search(),
    fetch(["https://imf.org/a"]),
    call("drive", "mcp__google-drive__search_files", { q: "budget" }, '"x"'),
    text("answer"),
  ];
  const grouped = groupToolSteps(items, drawn);
  expect(grouped.map((item) => item.kind)).toEqual(["tools", "text"]);
  expect(grouped[0]).toMatchObject({ id: "search", steps: items.slice(0, 3) });
});

test("one connector call keeps its own line, and anything the app draws stays where it is", () => {
  expect(groupToolSteps([search()], drawn)).toEqual([search()]);
  const chart = call("chart", "showBarChart");
  const help = call("help", "computer_request_help");
  for (const boundary of [chart, help, text("between")]) {
    const grouped = groupToolSteps([search("a"), boundary, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toEqual(["a", boundary.id, "b"]);
  }
});

test("a run of tools the app does not draw folds like connector calls do", () => {
  const commands = ["1", "2", "3", "4", "5"].map((n) =>
    call(`cmd${n}`, "run_command", { command: "echo 5" }, '"5"'),
  );
  const grouped = groupToolSteps([...commands, text("answer")], drawn);
  expect(grouped.map((item) => item.kind)).toEqual(["tools", "text"]);
  expect(grouped[0]).toMatchObject({ id: "cmd1", steps: commands });
  // On its own it keeps its own line, as a lone connector call does.
  expect(groupToolSteps([commands[0] as ToolItem], drawn)).toEqual([
    commands[0] as ToolItem,
  ]);
  // And it joins a run of connector calls rather than splitting it.
  const mixed = groupToolSteps([search("a"), commands[0] as ToolItem], drawn);
  expect(mixed.map((item) => item.kind)).toEqual(["tools"]);
});

test("a tool the app draws ends a run, whatever it is called", () => {
  const grouped = groupToolSteps(
    [
      call("a", "run_command", {}, '"x"'),
      call("b", "run_command", {}, '"x"'),
      call("chart", "showBarChart"),
      call("c", "run_command", {}, '"x"'),
    ],
    drawn,
  );
  expect(grouped.map((item) => item.id)).toEqual(["a", "chart", "c"]);
});

test("the tools CopilotKit has a renderer for are the ones the app draws", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CopilotKitContext.Provider
      value={
        {
          copilotkit: {
            renderToolCalls: [{ name: "showBarChart" }],
            subscribe: () => ({ unsubscribe() {} }),
          },
        } as never
      }
    >
      {children}
    </CopilotKitContext.Provider>
  );
  const { result } = renderHook(() => useDrawnTool(), { wrapper });
  expect(result.current("showBarChart")).toBe(true);
  expect(result.current("run_command")).toBe(false);
  // Outside a provider nothing is drawn, so nothing is held back from a group.
  const bare = renderHook(() => useDrawnTool());
  expect(bare.result.current("showBarChart")).toBe(false);
});

test("a request to connect the person's own account is never folded away", () => {
  const consent = call(
    "consent",
    "mcp__gmail__send",
    {},
    JSON.stringify(
      'Refused. [team-bot-consent]{"botId":"b","serverId":"gmail"} Use your own Gmail?',
    ),
  );
  const grouped = groupToolSteps([search("a"), consent, search("b")], drawn);
  expect(grouped.map((item) => item.id)).toContain("consent");
});

test("a request to connect an app at all is never folded away either", () => {
  const prompt = call(
    "connect",
    "mcp__notion__search",
    {},
    JSON.stringify(
      'Refused. [connect-app]{"serverId":"srv_notion","title":"Notion"} You have not connected your Notion account. Connect it and ask again.',
    ),
  );
  const grouped = groupToolSteps([search("a"), prompt, search("b")], drawn);
  expect(grouped.map((item) => item.id)).toContain("connect");
});

test("a refusal that needs an administrator, or a lost account, is never folded away either", () => {
  for (const reason of ["shared", "reconnect"]) {
    const prompt = call(
      reason,
      "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
      {},
      JSON.stringify(
        `Refused. [connect-app]{"serverId":"composio-gmail","title":"Gmail","agentId":"expenses","reason":"${reason}"} Gmail needs an account.`,
      ),
    );
    const grouped = groupToolSteps([search("a"), prompt, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toContain(reason);
  }
});

test("the app-access card stays out of a group, even before its answer arrives", () => {
  /*
   * A server tool, so no renderer registers it and the registry cannot say it is drawn. Folded
   * while it ran, the card would land inside "Used N tools" and then jump out once answered.
   */
  for (const result of [
    undefined,
    JSON.stringify(
      '[connect-app]{"serverId":"composio-gmail","title":"Gmail","agentId":"expenses","reason":"access"} Gmail is switched off on this deployment.',
    ),
  ]) {
    const card = call("card", "show_app_access", { app: "gmail" }, result);
    const grouped = groupToolSteps([search("a"), card, search("b")], drawn);
    expect(grouped.map((item) => item.id)).toEqual(["a", "card", "b"]);
  }
});

test("show_app_access is named in words in a step's details too, and keeps its words to the model out", () => {
  const running = stepDetails(call("card", "show_app_access", { app: "x" }));
  expect(running.label).toBe("Revisando tus apps");
  const done = stepDetails(
    call(
      "card",
      "show_app_access",
      { app: "x" },
      JSON.stringify(
        "This deployment has no app called x, so there is nothing to show. Say so plainly; do not browse to it instead.",
      ),
    ),
  );
  expect(done.label).toBe("Revisé tus apps");
  expect(done.output).toBeUndefined();
});

test("grouped failures appear on the tool lines without a separate widget", () => {
  const group: ToolGroup = {
    kind: "tools",
    id: "a",
    steps: [
      search("a", JSON.stringify("Refused. Not allowed here.")),
      search("b", JSON.stringify("That tool could not be called: timeout")),
    ],
  };
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity group={group} active={false} />
    </QueryClientProvider>,
  );
  expect(view.getAllByText(/Tuve un problema al usar/)).toHaveLength(2);
  expect(view.container.querySelector(".tool-line")).toBeNull();
  expect(view.queryByText(/2 problemas|Not allowed here|timeout/)).toBeNull();
});

test("each tool keeps the same row and wrench when it completes or fails", () => {
  const searchCall = call("s", "mcp__exa__web_search_exa");
  const fetchCall = call("f", "mcp__exa__web_fetch_exa");
  const client = new QueryClient();
  const group: ToolGroup = { kind: "tools", id: "s", steps: [searchCall, fetchCall] };
  const draw = (steps: ToolGroup["steps"]) => (
    <QueryClientProvider client={client}>
      <ToolActivity group={{ ...group, steps }} active />
    </QueryClientProvider>
  );
  const view = render(draw(group.steps));
  const rows = [...view.container.querySelectorAll("[data-tool-state]")];
  const icons = rows.map((row) => row.querySelector("svg"));
  expect(rows).toHaveLength(2);
  expect(icons.every(Boolean)).toBe(true);
  expect(view.getAllByText(/voy a usar la herramienta/)).toHaveLength(2);

  view.rerender(draw([
    { ...searchCall, result: '"Results"' },
    { ...fetchCall, result: '"That tool could not be called: timeout"' },
  ]));

  const updated = [...view.container.querySelectorAll("[data-tool-state]")];
  expect(updated).toHaveLength(2);
  expect(updated[0]).toBe(rows[0]);
  expect(updated[1]).toBe(rows[1]);
  expect(updated[0]?.querySelector("svg")).toBe(icons[0]);
  expect(updated[1]?.querySelector("svg")).toBe(icons[1]);
  expect(updated[0]?.textContent).toMatch(/Terminé de usar la herramienta/);
  expect(updated[1]?.textContent).toMatch(/Tuve un problema al usar/);
  expect(view.queryByText(/voy a usar la herramienta/)).toBeNull();
});
