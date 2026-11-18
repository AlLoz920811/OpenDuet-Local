import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { RoutinesList } from "@/components/routines/routines-list";
import {
  type RoutineRecord,
  routineKeys,
  type SweepRecord,
} from "@/lib/routines/queries";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

function renderRoutines(sweep?: SweepRecord, routines: RoutineRecord[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const setSweep = (sweep?: SweepRecord) =>
    client.setQueryData(routineKeys.list(), { routines, sweep });
  setSweep(sweep);
  const view = render(
    <QueryClientProvider client={client}>
      <RoutinesList />
    </QueryClientProvider>,
  );
  return { view, setSweep };
}

test("an empty list warns before the first task when the scheduler is stopped and clears the warning on recovery", async () => {
  const { view, setSweep } = renderRoutines({
    working: false,
    lastSweptAt: "2026-01-01T00:00:00.000Z",
  });
  expect(view.getByRole("alert").textContent).toContain("está detenido");
  expect(
    view.getByRole("button", { name: "Nueva tarea programada" }),
  ).toBeDefined();
  act(() => {
    setSweep({ working: true, lastSweptAt: new Date().toISOString() });
  });
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
});

test("a scheduler that never checked in is distinguished from missing health data", async () => {
  const { view, setSweep } = renderRoutines();
  expect(view.queryByRole("alert")).toBeNull();
  act(() => {
    setSweep({ working: false, lastSweptAt: null });
  });
  expect((await view.findByRole("alert")).textContent).toContain(
    "Aún no se ha registrado una comprobación",
  );
});

test("a finished one-time task keeps its history and cannot be reactivated or run again", () => {
  const runAt = "2026-11-17T20:56:00.000Z";
  const { view } = renderRoutines(undefined, [
    {
      id: "once",
      agentId: "openduet",
      schedule: "Una sola vez",
      runAt,
      timezone: "America/Mexico_City",
      instruction: "Prueba única",
      channel: { id: "test-channel", name: null, gone: true },
      enabled: false,
      nextRunAt: null,
      lastRun: { status: "succeeded", at: runAt },
    },
  ]);
  expect(view.getByText("Sin próximas ejecuciones")).toBeDefined();
  expect(
    view.getByRole("button", { name: /Historial de la rutina/ }),
  ).toBeDefined();
  expect(view.queryByText("En pausa")).toBeNull();
  expect(view.queryByRole("switch")).toBeNull();
  expect(view.queryByRole("button", { name: /Ejecutar ahora/ })).toBeNull();
});
