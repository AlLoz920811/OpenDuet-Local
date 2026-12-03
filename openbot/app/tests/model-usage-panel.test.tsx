import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ModelUsageReport } from "@openbot/shared/model-usage";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { ModelUsagePanel } from "@/components/usage/model-usage-panel";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => cleanup());
afterAll(() => GlobalRegistrator.unregister());

const report: ModelUsageReport = {
  sampledAt: 100_000,
  sources: [],
  catalog: [
    {
      id: "openai/used",
      provider: "openai",
      model: "used",
      roles: ["Modelo principal", "Multiagente: orchestrator"],
      status: "active",
      measurements: [
        {
          sourceId: "server",
          label: "Servidor",
          snapshot: {
            id: "1",
            provider: "openai",
            model: "used",
            since: 1,
            sampledAt: 100_000,
            tokensPerMinute: 24_000,
            requestsPerMinute: 20,
            reservedTokens: 20_000,
            requestsInMinute: 1,
            requests: 1,
            queued: 1,
            readyAt: 105_000,
            cooldownUntil: 105_000,
            reportedResponses: 1,
            unreportedResponses: 0,
            actual: { input: 100, output: 20, total: 120 },
            actualInMinute: { input: 100, output: 20, total: 120 },
            requestBreakdown: {
              instructions: 80, currentTurn: 20, history: 10, toolResults: 121,
              toolSchemas: 40, other: 128, outputReserve: 512, inputLimit: 24_000,
              contextTokensSaved: 2_000,
              sampledAt: 99_000,
            },
          },
        },
      ],
    },
    {
      id: "google/new",
      provider: "google",
      model: "new",
      roles: ["Multiagente: developer"],
      status: "unused",
      measurements: [],
    },
    {
      id: "anthropic/offline",
      provider: "anthropic",
      model: "offline",
      roles: ["Multiagente: visual"],
      status: "unavailable",
      measurements: [
        { sourceId: "harness-0", label: "Agente", snapshot: null },
      ],
    },
  ],
};

test("architecture models and three states render; unknown metrics never become a zero or an available quota", () => {
  const view = render(
    <ModelUsagePanel report={report} now={100_000} stale={false} />,
  );
  expect(view.getAllByRole("article")).toHaveLength(3);
  expect(view.getByRole("article", { name: "new" }).textContent).toContain(
    "Sin uso",
  );
  const offline = view.getByRole("article", { name: "offline" });
  expect(offline.textContent).toContain("Sin medición disponible");
  expect(offline.textContent).not.toContain("24,000");
  expect(offline.querySelector('[role="progressbar"]')).toBeNull();
  expect(view.getByText("0:05")).toBeTruthy();
});

test("reference models, unrelated live traffic and unrelated source failures do not appear or inflate counts", () => {
  const view = render(
    <ModelUsagePanel
      report={{
        ...report,
        sources: [
          {
            id: "unrelated",
            label: "Servicio ajeno",
            available: false,
            models: [],
          },
        ],
        catalog: [
          ...(report.catalog ?? []),
          {
            id: "anthropic/legacy",
            provider: "anthropic",
            model: "legacy",
            roles: ["Catálogo de OpenDuet"],
            status: "unused",
            measurements: [],
          },
          {
            id: "google/other-active",
            provider: "google",
            model: "other-active",
            roles: ["Voz"],
            status: "active",
            measurements: [],
          },
        ],
      }}
      now={100_000}
      stale={false}
    />,
  );
  expect(view.getByRole("button", { name: "Todos 3" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Activos 1" })).toBeTruthy();
  expect(view.queryByRole("article", { name: "legacy" })).toBeNull();
  expect(view.queryByRole("article", { name: "other-active" })).toBeNull();
  expect(view.queryByText(/Servicio ajeno no está disponible/)).toBeNull();
  expect(view.queryByText("Modelo principal")).toBeNull();
});

test("missing architecture registration never falls back to displaying every observed model", () => {
  const view = render(
    <ModelUsagePanel
      report={{ sampledAt: 1, sources: [], catalog: undefined }}
      now={1}
      stale={false}
    />,
  );
  expect(view.queryByRole("article")).toBeNull();
  expect(
    view.getByText(
      "No se encontraron modelos de la arquitectura en el reporte de consumo.",
    ),
  ).toBeTruthy();
});

test("state filters work and remain selected through telemetry refresh, including empty state", () => {
  const view = render(
    <ModelUsagePanel report={report} now={100_000} stale={false} />,
  );
  const unused = view.getByRole("button", { name: "Sin uso 1" });
  fireEvent.click(unused);
  expect(unused.getAttribute("aria-pressed")).toBe("true");
  expect(view.getAllByRole("article")).toHaveLength(1);
  expect(view.getByRole("article", { name: "new" })).toBeTruthy();
  view.rerender(
    <ModelUsagePanel
      report={{
        ...report,
        catalog: report.catalog?.filter((entry) => entry.status !== "unused"),
      }}
      now={101_000}
      stale={false}
    />,
  );
  expect(view.getByText("No hay modelos en este estado.")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Todos 2" }));
  expect(view.getAllByRole("article")).toHaveLength(2);
});

function twoSources(): ModelUsageReport {
  const combined = structuredClone(report);
  const entry = combined.catalog![0]!;
  const server = entry.measurements[0]!.snapshot!;
  server.actualInMinute = { input: 10, output: 2, total: 12 };
  entry.measurements.push({
    sourceId: "harness-0",
    label: "Agente",
    snapshot: {
      ...server,
      // Snapshot ids are local to a process, not unique across sources.
      id: server.id,
      since: 50_000,
      tokensPerMinute: 8_000,
      reservedTokens: 1_000,
      actual: { input: 300, output: 40, total: 340 },
      actualInMinute: { input: 30, output: 4, total: 34 },
    },
  });
  return combined;
}

test("one model total expands into independent source budgets and stays open on refresh", () => {
  const combined = twoSources();
  const view = render(
    <ModelUsagePanel report={combined} now={100_000} stale={false} />,
  );
  const row = within(view.getByRole("article", { name: "used" }));
  expect(row.getByText("460")).toBeTruthy();
  expect(row.getByText("400 entrada · 60 salida")).toBeTruthy();
  expect(row.getByText("46 tokens")).toBeTruthy();
  expect(row.queryByText(/Servidor ·/)).toBeNull();
  expect(row.queryByText(/Agente ·/)).toBeNull();
  expect(row.queryByRole("progressbar")).toBeNull();
  const toggle = row.getByRole("button", { name: "Ver desglose por origen" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(row.getByText(/Servidor · Desde/)).toBeTruthy();
  expect(row.getByText(/Agente · Desde/)).toBeTruthy();
  expect(row.getByText("120")).toBeTruthy();
  expect(row.getByText("340")).toBeTruthy();
  expect(
    row
      .getAllByRole("progressbar")
      .map((bar) => bar.getAttribute("aria-valuemax")),
  ).toEqual(["24000", "8000"]);
  const refreshed = structuredClone(combined);
  refreshed.catalog![0]!.measurements[1]!.snapshot!.actual = {
    input: 500,
    output: 50,
    total: 550,
  };
  view.rerender(
    <ModelUsagePanel report={refreshed} now={102_000} stale={false} />,
  );
  expect(row.getByText("670")).toBeTruthy();
  expect(row.getByText("550")).toBeTruthy();
  fireEvent.click(
    row.getByRole("button", { name: "Ocultar desglose por origen" }),
  );
  expect(row.queryByText(/Servidor ·/)).toBeNull();
  expect(row.getByText("670")).toBeTruthy();
});

test("a missing source produces a partial total instead of inventing zero or retaining its old count", () => {
  const combined = twoSources();
  const view = render(
    <ModelUsagePanel report={combined} now={100_000} stale={false} />,
  );
  const row = within(view.getByRole("article", { name: "used" }));
  const offline = structuredClone(combined);
  offline.catalog![0]!.measurements[1]!.snapshot = null;
  offline.catalog![0]!.status = "unavailable";
  view.rerender(
    <ModelUsagePanel report={offline} now={102_000} stale={false} />,
  );
  expect(row.getByText("120")).toBeTruthy();
  expect(row.getByText(/Total parcial:/)).toBeTruthy();
  expect(row.queryByText("460")).toBeNull();
  fireEvent.click(row.getByRole("button", { name: "Ver desglose por origen" }));
  expect(row.getByText("Agente · Sin telemetría")).toBeTruthy();
  expect(row.getAllByRole("progressbar")).toHaveLength(1);
});

test("missing usage is labelled partial, unknown totals stay unknown and measured zero stays zero", () => {
  const combined = twoSources();
  const remote = combined.catalog![0]!.measurements[1]!.snapshot!;
  remote.reportedResponses = 0;
  remote.unreportedResponses = 1;
  remote.actual = { input: 0, output: 0, total: 0 };
  remote.actualInMinute = { input: 0, output: 0, total: 0 };
  const view = render(
    <ModelUsagePanel report={combined} now={100_000} stale={false} />,
  );
  const row = within(view.getByRole("article", { name: "used" }));
  expect(row.getByText("120")).toBeTruthy();
  expect(row.getByText(/Total parcial:/)).toBeTruthy();
  const unknown = structuredClone(combined);
  for (const measurement of unknown.catalog![0]!.measurements)
    measurement.snapshot = null;
  view.rerender(
    <ModelUsagePanel report={unknown} now={100_000} stale={false} />,
  );
  expect(
    row.getByText("Tokens consumidos").parentElement?.querySelector("dd")
      ?.textContent,
  ).toBe("—");
  expect(row.queryByText("0")).toBeNull();
  const zero = twoSources();
  for (const { snapshot } of zero.catalog![0]!.measurements) {
    snapshot!.actual = { input: 0, output: 0, total: 0 };
    snapshot!.actualInMinute = { input: 0, output: 0, total: 0 };
  }
  view.rerender(<ModelUsagePanel report={zero} now={102_000} stale />);
  expect(row.getByText("0")).toBeTruthy();
  expect(row.getByText("0 tokens")).toBeTruthy();
  expect(
    row.getByText("Tokens consumidos").parentElement?.querySelector("dd")
      ?.textContent,
  ).toBe("0");
  expect(row.queryByText(/Total parcial:/)).toBeNull();
  expect(row.getByText(/Sin actualizar/)).toBeTruthy();
});

test("model and general costs combine sources once, survive filtering, and update with telemetry", () => {
  const priced = twoSources();
  const entry = priced.catalog![0]!;
  entry.id = "openai/gpt-6.1-sol";
  entry.model = "gpt-6.1-sol";
  const view = render(
    <ModelUsagePanel report={priced} now={100_000} stale={false} />,
  );
  const total = within(view.getByRole("region", { name: "Consumo total" }));
  const row = within(view.getByRole("article", { name: "gpt-6.1-sol" }));
  expect(total.getByText("$0.0014 USD")).toBeTruthy();
  expect(total.getByText("460")).toBeTruthy();
  expect(total.getByText(/Total parcial:/)).toBeTruthy();
  expect(row.getByText("$0.0014 USD")).toBeTruthy();
  const pairedAmounts = row.getByText("Tokens consumidos").closest("dl");
  expect(pairedAmounts?.textContent).toContain("460");
  expect(pairedAmounts?.textContent).toContain("Gasto acumulado estimado");
  expect(pairedAmounts?.textContent).toContain("$0.0014 USD");
  expect(
    row.getByText(/Por 1 millón de tokens: \$2.00 entrada · \$10.00 salida/),
  ).toBeTruthy();
  expect(
    row
      .getByRole("link", {
        name: "Fuente de precios de gpt-6.1-sol",
        hidden: true,
      })
      .getAttribute("href"),
  ).toContain("microsoft.com");
  fireEvent.click(row.getByRole("button", { name: "Ver desglose por origen" }));
  expect(row.getByText("$0.0004 USD")).toBeTruthy();
  expect(row.getByText("$0.0010 USD")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Sin uso 1" }));
  expect(total.getByText("$0.0014 USD")).toBeTruthy();
  expect(view.queryByRole("article", { name: "gpt-6.1-sol" })).toBeNull();
  const refreshed = structuredClone(priced);
  refreshed.catalog![0]!.measurements[1]!.snapshot!.actual = {
    input: 300,
    output: 100,
    total: 400,
  };
  view.rerender(<ModelUsagePanel report={refreshed} now={102_000} stale />);
  expect(total.getByText("$0.0020 USD")).toBeTruthy();
  expect(total.getByText("520")).toBeTruthy();
  expect(total.getByText(/Sin actualizar/)).toBeTruthy();
});

test("cost distinguishes unknown telemetry, unpriced models, inactivity and tiny positive amounts", () => {
  const priced = structuredClone(report);
  const entry = priced.catalog![0]!;
  entry.model = "gpt-6-luna";
  entry.measurements[0]!.snapshot!.actual = { input: 1, output: 0, total: 1 };
  const view = render(
    <ModelUsagePanel report={priced} now={100_000} stale={false} />,
  );
  const row = within(view.getByRole("article", { name: "gpt-6-luna" }));
  expect(row.getByText("< $0.0001 USD")).toBeTruthy();
  expect(view.getAllByText("Precio no configurado.")).toHaveLength(2);
  const offline = structuredClone(priced);
  offline.catalog![0]!.measurements[0]!.snapshot = null;
  view.rerender(
    <ModelUsagePanel report={offline} now={100_000} stale={false} />,
  );
  expect(row.getByText("Sin datos suficientes de consumo.")).toBeTruthy();
  expect(row.queryByText("$0.0000 USD")).toBeNull();
  const idle = structuredClone(priced);
  Object.assign(idle.catalog![0]!.measurements[0]!.snapshot!, {
    requests: 0,
    reportedResponses: 0,
    actual: { input: 0, output: 0, total: 0 },
  });
  view.rerender(<ModelUsagePanel report={idle} now={100_000} stale={false} />);
  expect(row.getByText("$0.0000 USD")).toBeTruthy();
  expect(
    row.getByText("Tokens consumidos").parentElement?.querySelector("dd")
      ?.textContent,
  ).toBe("0");
});

test("input and output spend retain precision instead of contradicting the rounded total", () => {
  const priced = structuredClone(report);
  const entry = priced.catalog![0]!;
  entry.model = "gpt-6.1-sol";
  entry.measurements[0]!.snapshot!.actual = {
    input: 351_525,
    output: 3_095,
    total: 354_620,
  };
  const view = render(
    <ModelUsagePanel report={priced} now={100_000} stale={false} />,
  );
  const row = within(view.getByRole("article", { name: "gpt-6.1-sol" }));
  expect(row.getByText("354,620")).toBeTruthy();
  expect(row.getByText("$0.7340 USD")).toBeTruthy();
  expect(
    row.getByText("$0.70305 USD entrada · $0.03095 USD salida"),
  ).toBeTruthy();
});

test("consumption labels the latest request estimate separately from provider usage", () => {
  const view = render(<ModelUsagePanel report={report} now={100_000} stale={false} />);
  const breakdown = within(view.getByRole("region", { name: "Tokens por componente" }));
  expect(breakdown.getByText("Resultados de herramientas")).toBeTruthy();
  expect(breakdown.getByText("121")).toBeTruthy();
  expect(breakdown.getByText("Reserva para la respuesta")).toBeTruthy();
  expect(breakdown.getByText("512")).toBeTruthy();
  expect(breakdown.getByText(/Entrada estimada: 399 \/ 24,000 tokens/)).toBeTruthy();
  expect(breakdown.getByText(/2,000 tokens de entrada ahorrados/)).toBeTruthy();
});
