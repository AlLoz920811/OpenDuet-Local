import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { earthMapGeoJson } from "@openbot/shared/earth-change-map";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { markUntrusted } from "../../server/src/untrusted-content";
import { EarthChangeMap } from "../src/components/channels/earth-change-map";
import {
  DelegatedEarthMapCard,
  readDelegatedEarthMaps,
  readEarthMapResult,
} from "../src/lib/copilot/earth-change-map-tool";
import { approvalInboxOptions } from "../src/lib/approvals";
import { earthMapFixture } from "./earth-change-map.fixture";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("keyboard cell selection, zoom reset and numerical scale are functional", () => {
  const view = render(<EarthChangeMap data={earthMapFixture} />);
  expect(view.getByRole("img").getAttribute("aria-labelledby")).toBeTruthy();
  const cells = view.getByLabelText("Consultar celda del mapa");
  fireEvent.change(cells, { target: { value: "1" } });
  expect(view.getByText(/Celda 2: similitud 0.5/).textContent).toContain(
    "50 m²",
  );
  const zoomOut = view.getByLabelText("Alejar mapa");
  expect(zoomOut.hasAttribute("disabled")).toBe(true);
  fireEvent.click(view.getByLabelText("Acercar mapa"));
  expect(zoomOut.hasAttribute("disabled")).toBe(false);
  const map = view.getByRole("img");
  const transforms = () =>
    [...map.querySelectorAll("g[transform]")].map((g) =>
      g.getAttribute("transform"),
    );
  const beforePan = transforms();
  fireEvent.keyDown(map, { key: "ArrowRight" });
  expect(transforms()).not.toEqual(beforePan);
  fireEvent.click(view.getByLabelText("Restablecer vista del mapa"));
  expect(zoomOut.hasAttribute("disabled")).toBe(true);
  const initial = [...view.container.querySelectorAll('path[fill^="rgb"]')].map(
    (p) => p.getAttribute("fill"),
  );
  fireEvent.change(view.getByLabelText("Escala de diferencias"), {
    target: { value: "observed" },
  });
  const adjusted = [
    ...view.container.querySelectorAll('path[fill^="rgb"]'),
  ].map((p) => p.getAttribute("fill"));
  expect(adjusted).not.toEqual(initial);
  expect(view.getByText(/Colores ajustados al rango observado/)).toBeTruthy();
});
test("missing observations have an explicit empty state and no fabricated zero mean", () => {
  const data = structuredClone(earthMapFixture);
  for (const cell of data.cells) cell.similarity = null;
  data.statistics = {
    ...data.statistics,
    validAreaM2: 0,
    validCells: 0,
    missingCells: 2,
    meanSimilarity: null,
    minSimilarity: null,
    maxSimilarity: null,
  };
  const view = render(<EarthChangeMap data={data} />);
  expect(view.getByRole("status").textContent).toContain(
    "No hay observaciones válidas",
  );
  expect(view.getByText(/Distancia media ponderada/).textContent).toContain(
    "sin datos",
  );
});
test("the chat reader validates both native envelopes and runtime encoded strings", () => {
  const native = markUntrusted(
    JSON.stringify(earthMapFixture),
    "Google Earth Engine",
  );
  expect(readEarthMapResult(native)?.name).toBe("Jardín Zenea");
  expect(readEarthMapResult(JSON.stringify(native))?.cells).toHaveLength(2);
  expect(readEarthMapResult("Refused. No access.")).toBeNull();
  expect(
    readEarthMapResult(
      JSON.stringify({ ...earthMapFixture, cells: [{ x: "bad" }] }),
    ),
  ).toBeNull();
});
test("GeoJSON names pixel-center geometry and preserves missing values", () => {
  const data = structuredClone(earthMapFixture);
  data.cells[1]!.similarity = null;
  const geo = earthMapGeoJson(data);
  expect(geo.features[0]!.geometry?.type).toBe("Polygon");
  expect(geo.features[1]!.geometry?.type).toBe("Point");
  expect(geo.features[2]!.properties).toMatchObject({
    cosineSimilarity: null,
    cosineDistance: null,
    geometryRepresents: "pixel center",
  });
});

const delegatedFixture = () => ({
  id: "synthetic-workflow",
  objective: "Comparación sintética delegada del Jardín Zenea",
  status: "completed",
  tasks: [
    {
      id: "geo",
      role: "geospatial",
      geospatialMaps: [
        { toolCallId: "synthetic-area-call", map: earthMapFixture },
      ],
    },
  ],
});
test("chat renders and interacts with the exact map returned by a delegated workflow", () => {
  const serialized = JSON.stringify(delegatedFixture());
  expect(readDelegatedEarthMaps(JSON.stringify(serialized))[0]?.map).toEqual(
    earthMapFixture,
  );
  const view = render(<DelegatedEarthMapCard result={serialized} />);
  expect(view.getByRole("img")).toBeTruthy();
  fireEvent.change(view.getByLabelText("Consultar celda del mapa"), {
    target: { value: "1" },
  });
  expect(view.getByText(/Celda 2: similitud 0.5/)).toBeTruthy();
});
test("the delegated map renders without a workflow summary or identifier", () => {
  const { id, status, tasks } = delegatedFixture();
  const serialized = JSON.stringify({ id, status, tasks });
  expect(readDelegatedEarthMaps(serialized)).toEqual([
    { toolCallId: "synthetic-area-call", map: earthMapFixture },
  ]);
  const view = render(<DelegatedEarthMapCard result={serialized} />);
  expect(view.queryByText("Completado")).toBeNull();
  expect(
    view.queryByRole("link", { name: "Ver actividad de los agentes" }),
  ).toBeNull();
  expect(view.container.textContent).not.toContain(id);
  expect(view.getByRole("img")).toBeTruthy();
  expect(view.queryByText(serialized)).toBeNull();
});
test("a delegated workflow exposes the approval pause and updates it when resolved", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const key = approvalInboxOptions().queryKey;
  const inbox = {
    enabled: true,
    requests: [
      {
        id: "approval-focus",
        status: "pending",
        createdAt: "2026-11-24T00:00:00.000Z",
        action: {
          botId: "openduet",
          threadId: "conversation",
          toolRef: "windows-desktop/focus_window",
          toolCallId: "focus",
          effect: "computer_act",
          scope: "desktop",
          args: {},
          target: {},
        },
      },
    ],
    questions: [],
    rules: [],
    teamRules: [],
  };
  client.setQueryData(key, inbox);
  const result = JSON.stringify({
    id: "navigation",
    status: "waiting",
    tasks: [
      {
        id: "read-heading",
        role: "visual",
        model: "gpt-6.1-terra",
        status: "waiting",
        pendingAction: [
          { callId: "focus", tool: "mcp__windows-desktop__focus_window" },
        ],
      },
    ],
  });
  const view = render(
    <QueryClientProvider client={client}>
      <DelegatedEarthMapCard result={result} />
    </QueryClientProvider>,
  );
  expect(view.getByRole("button", { name: "Permitir una vez" })).toBeTruthy();
  expect(view.queryByText("Trabajo multiagente")).toBeNull();
  await act(async () => {
    client.setQueryData(key, { ...inbox, requests: [] });
  });
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Permitir una vez" })).toBeNull(),
  );
});

test("delegated map reader rejects incomplete maps and does not promote model prose to observed data", () => {
  const run = delegatedFixture();
  expect(readDelegatedEarthMaps("Refused. No access.")).toEqual([]);
  expect(
    readDelegatedEarthMaps(
      JSON.stringify({
        ...run,
        tasks: [
          {
            id: "geo",
            role: "geospatial",
            outcome: { text: JSON.stringify(earthMapFixture) },
          },
        ],
      }),
    ),
  ).toEqual([]);
  run.tasks[0]!.role = "memory";
  expect(readDelegatedEarthMaps(JSON.stringify(run))).toEqual([]);
  run.tasks[0]!.role = "geospatial";
  expect(
    readDelegatedEarthMaps(
      JSON.stringify({
        ...run,
        tasks: [
          {
            ...run.tasks[0],
            geospatialMaps: [{ toolCallId: "bad", map: { cells: [] } }],
          },
        ],
      }),
    ),
  ).toEqual([]);
});
