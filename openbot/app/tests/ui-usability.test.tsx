import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { PageSection } from "@/components/layout/page-shell";
import { shortcutForPath, TabBar } from "@/components/shell/tab-bar";
import {
  HostFoldersSection,
  Route as ComputersRoute,
} from "@/routes/_authed/admin/computers";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { hostAccessKeys } from "@/lib/computers/host-access";
import { computerKeys } from "@/lib/computers/queries";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

function draw(children: ReactNode, path = "/settings") {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => children }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(<RouterProvider router={router} />);
}

test("secondary routes keep a meaningful active destination without matching unrelated prefixes", () => {
  expect(shortcutForPath("/settings/notifications")).toBe("settings");
  expect(shortcutForPath("/admin/computers")).toBe("settings");
  expect(shortcutForPath("/bots/example")).toBe("settings");
  expect(shortcutForPath("/connections/google")).toBe("connections");
  expect(shortcutForPath("/settings-other")).toBeNull();
});

test("conversation history remains reachable from secondary pages", async () => {
  let opened = 0;
  const view = draw(
    <TabBar
      current="settings"
      desktopOnly
      onMenu={() => {
        opened++;
      }}
    />,
  );
  const history = await view.findByRole("button", { name: "Conversaciones" });
  fireEvent.click(history);
  expect(opened).toBe(1);
  expect(
    view
      .getByRole("link", { name: "Configuración" })
      .getAttribute("aria-current"),
  ).toBe("page");
});

const folders = {
  botIds: ["agent"],
  connected: false,
  grants: [],
  loading: false,
  nameFor: () => "Asistente",
  onGrant: () => {},
  onRevoke: () => {},
  onStop: () => {},
  pending: [],
  problem: null,
  requestingBotId: null,
  revokingGrantId: null,
  stopping: false,
};

test("unavailable desktop integration offers an explanation instead of dead buttons", () => {
  const view = render(<HostFoldersSection {...folders} />);
  expect(view.getByText(/El selector de carpetas requiere/)).toBeTruthy();
  expect(view.queryByRole("button")).toBeNull();
});

test("unavailable desktop integration does not hide existing grants or their revoke action", async () => {
  const view = draw(
    <HostFoldersSection
      {...folders}
      grants={[
        {
          id: "grant",
          botId: "agent",
          actorId: "user",
          displayName: "Example folder",
        },
      ]}
    />,
  );
  expect(await view.findByText("Example folder")).toBeTruthy();
  expect(view.getByRole("button", { name: "Revocar" })).toBeTruthy();
});

test("host integration errors are distinct from offline and loading states", () => {
  const view = render(
    <HostFoldersSection
      {...folders}
      problem="No se pudo comprobar el acceso."
    />,
  );
  expect(view.getByRole("alert").textContent).toContain("No se pudo comprobar");
  expect(view.queryByText(/No está disponible en esta sesión/)).toBeNull();
  view.rerender(<HostFoldersSection {...folders} loading />);
  expect(view.getByRole("status").textContent).toContain("Comprobando");
});

test("section actions remain usable even when a group has no heading", () => {
  let count = 0;
  const view = render(
    <PageSection
      action={
        <button
          type="button"
          onClick={() => {
            count++;
          }}
        >
          Agregar
        </button>
      }
    />,
  );
  fireEvent.click(view.getByRole("button", { name: "Agregar" }));
  expect(count).toBe(1);
});

test("reset and update explain consequences and cancelling never submits an operation", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(computerKeys.fleet(), {
    computers: [
      {
        botId: "demo",
        running: false,
        startedAt: null,
        egress: "network policy filter",
        updateAvailable: true,
      },
    ],
  });
  client.setQueryData(hostAccessKeys.status(), {
    connected: false,
    grants: [],
    pending: [],
  });
  client.setQueryData(agentListQueryOptions().queryKey, [
    {
      id: "demo",
      name: "Asistente de prueba",
      title: "",
      roleDescription: "",
      avatarSeed: "demo",
      visibility: "private",
      endpoint: null,
      builtIn: true,
      hasAuth: false,
      hasCallbackToken: false,
      hidden: false,
      pinned: false,
      systemOwned: false,
      canManage: true,
      mine: true,
    },
  ]);
  const originalFetch = global.fetch;
  let requests = 0;
  global.fetch = (async () => {
    requests++;
    return Response.json({});
  }) as unknown as typeof fetch;
  try {
    const ComputersPage = ComputersRoute.options.component as ComponentType;
    const view = draw(
      <QueryClientProvider client={client}>
        <ComputersPage />
      </QueryClientProvider>,
    );
    fireEvent.click(await view.findByRole("button", { name: "Restablecer" }));
    const reset = await view.findByRole("dialog", {
      name: "¿Restablecer el navegador de Asistente de prueba?",
    });
    expect(
      within(reset).getByText(/Se eliminará el perfil del navegador/),
    ).toBeTruthy();
    fireEvent.click(within(reset).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    fireEvent.click(
      view.getByRole("button", { name: "Actualizar computadora" }),
    );
    const update = await view.findByRole("dialog", {
      name: "¿Actualizar la computadora de Asistente de prueba?",
    });
    expect(
      within(update).getByText(/se interrumpirá el trabajo en curso/),
    ).toBeTruthy();
    fireEvent.click(within(update).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(requests).toBe(0);
  } finally {
    cleanup();
    client.clear();
    global.fetch = originalFetch;
  }
});
