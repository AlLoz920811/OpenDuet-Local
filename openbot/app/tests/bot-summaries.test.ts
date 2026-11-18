import { expect, test } from "bun:test";
import {
  accessSummary,
  countLabel,
  memorySummary,
  reachSummary,
  setupSummary,
  sharingSummary,
} from "@/lib/agents/bot-summaries";
import { appConfig } from "../src/lib/generated/application-config";

test("counts read as words", () => {
  expect(countLabel(0, "routine", "routines", "No routines")).toBe(
    "No routines",
  );
  expect(countLabel(1, "routine", "routines", "No routines")).toBe("1 routine");
  expect(countLabel(3, "routine", "routines", "No routines")).toBe(
    "3 routines",
  );
});

test("access names skills and apps, or says there is nothing", () => {
  expect(accessSummary(0, 0)).toBe("Sin permisos asignados");
  expect(accessSummary(2, 0)).toBe("2 habilidades");
  expect(accessSummary(0, 1)).toBe("1 aplicación");
  expect(accessSummary(1, 3)).toBe("1 habilidad, 3 aplicaciones");
});

test("sharing names the audience", () => {
  expect(sharingSummary(undefined, "private")).toBe("Sin compartir");
  expect(sharingSummary({ audience: "team" }, "private")).toBe(
    "Todo el equipo",
  );
  expect(sharingSummary({ audience: "people" }, "private")).toBe(
    "Personas y grupos específicos",
  );
});

test("setup names where it runs", () => {
  expect(
    setupSummary({ builtIn: true, endpoint: "http://localhost:4201/ag-ui" }),
  ).toBe("Integrado");
  expect(
    setupSummary({
      builtIn: false,
      endpoint: "https://bots.example.com/ag-ui",
    }),
  ).toBe("bots.example.com");
  expect(setupSummary({ builtIn: false, endpoint: "not a url" })).toBe(
    "not a url",
  );
  expect(setupSummary({ builtIn: false, endpoint: null })).toBe("Integrado");
});

test("a public Bot nobody published is still open to everyone, not 'Not shared'", () => {
  expect(sharingSummary(undefined, "public")).toBe("Todos (público)");
});

test("reach names the places a Bot continues the conversation", () => {
  expect(reachSummary([])).toBe(`Solo en ${appConfig.brand.productName}`);
  expect(reachSummary(["slack"])).toBe("Slack");
  expect(reachSummary(["sms", "slack", "slack"])).toBe("Slack, SMS");
  expect(reachSummary(["teams"])).toBe("Microsoft Teams");
});

test("memory names the sources and whether research is on", () => {
  expect(memorySummary(0, false)).toBe("Sin conexiones");
  expect(memorySummary(2, false)).toBe("2 fuentes");
  expect(memorySummary(0, true)).toBe(
    "Investigación en segundo plano activada",
  );
  expect(memorySummary(1, true)).toBe(
    "1 fuente, investigación en segundo plano activada",
  );
});
