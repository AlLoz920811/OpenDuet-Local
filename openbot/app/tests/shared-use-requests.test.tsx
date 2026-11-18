// app/tests/shared-use-requests.test.tsx
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SharedUseRequests } from "../src/components/approvals/shared-use-requests";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
let role: "user" | "admin" = "admin";
let alreadyDecided = false;
const posted: string[] = [];
const request = {
  id: "r1",
  botId: "bot1",
  botName: "Helpdesk",
  ownerUserId: "dana",
  serverId: "gh",
  title: "Team GitHub",
  proposed: { audience: "team", outsideInput: true, members: [] },
  current: { audience: "owner", outsideInput: false, members: [] },
  reason: "refused_call",
  requestedBy: "sam",
  status: "pending",
  createdAt: "2026-10-07T03:00:00.000Z",
};
beforeEach(() => {
  posted.length = 0;
  alreadyDecided = false;
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(path);
      if (url === "/api/me")
        return Response.json({
          user: { id: "me", email: "me@example.test", role },
        });
      if (url === "/api/approvals/shared-use")
        return Response.json({ requests: [request] });
      if (init?.method === "POST") {
        posted.push(url);
        if (alreadyDecided)
          return Response.json(
            { error: "That request has already been decided." },
            { status: 409 },
          );
        return Response.json({ request: { ...request, status: "approved" } });
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

const draw = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SharedUseRequests />
    </QueryClientProvider>,
  );

describe("Solicitudes de cuentas compartidas", () => {
  test("shows what is asked against what is approved now, and why", async () => {
    role = "admin";
    const view = draw();
    expect(
      await view.findByText(
        "Helpdesk solicita acceso a la cuenta compartida de Team GitHub",
      ),
    ).toBeTruthy();
    expect(view.getByText("Ahora: Solo su propietario")).toBeTruthy();
    expect(
      view.getByText("Acceso solicitado: Todo el equipo, con entrada externa"),
    ).toBeTruthy();
    expect(
      view.getByText(
        "Se bloqueó una acción porque más personas pueden acceder a este asistente de las autorizadas.",
      ),
    ).toBeTruthy();
  });

  test("approving posts once", async () => {
    role = "admin";
    const view = draw();
    await userEvent.click(await view.findByRole("button", { name: "Aprobar" }));
    expect(posted).toEqual(["/api/approvals/shared-use/r1/approve"]);
  });

  test("a request another admin already answered says so", async () => {
    role = "admin";
    alreadyDecided = true;
    const view = draw();
    await userEvent.click(
      await view.findByRole("button", { name: "Rechazar" }),
    );
    expect(
      await view.findByText("That request has already been decided."),
    ).toBeTruthy();
  });

  test("is not drawn for someone who is not an administrator", async () => {
    role = "user";
    const view = draw();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(view.queryByText(/Solicitudes de cuentas compartidas/)).toBeNull();
  });
});
