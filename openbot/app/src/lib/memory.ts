import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";
import type { MemoryMail } from "@/lib/memory-mail";
export type MemoryRecord = {
  id: string;
  content: string;
  provenance: string;
  sourceId: string | null;
  enabled: boolean;
  reviewState: "unreviewed" | "confirmed" | "edited";
  /** `intelligence`: held by CopilotKit Intelligence for this person, formed outside OpenBot. */
  formedBy: "person" | "import" | "bot" | "intelligence";
  formedByAgentId: string | null;
  sourceApp: string | null;
  sourceRef?: string | null;
  sourceLink: string | null;
  observedAt: string | null;
  updatedAt: string;
};
export type MemorySource = {
  id: string;
  title: string;
  agentId: string;
  toolRef: string;
  enabled: boolean;
  syncStatus: "idle" | "running" | "succeeded" | "error";
  syncError: string | null;
  lastSyncAt: string | null;
};
export type MemorySourceTool = {
  ref: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
};
export const memoryKeys = {
  all: ["memory"] as const,
  sources: ["memory", "sources"] as const,
  available: (id: string) => ["memory", "available", id] as const,
  outlookArchives: ["memory", "outlook-archives"] as const,
  outlookPage: (id: string, page: number) =>
    ["memory", "outlook-page", id, page] as const,
};
export type OutlookMemoryArchive = {
  memoryId: string;
  state: "importing" | "complete" | "error";
  importedCount: number;
  error: string | null;
};
type OutlookMemoryPage = OutlookMemoryArchive & {
  page: number;
  pageSize: number;
  messages: Omit<MemoryMail, "offset">[];
};
export const isOutlookMemory = (memory: MemoryRecord) =>
  memory.formedBy === "import" &&
  (memory.sourceRef === "microsoft-outlook/outlook_list_messages" ||
    memory.sourceRef === "microsoft-outlook-personal/outlook_list_messages");

export const outlookArchivesQueryOptions = () =>
  queryOptions({
    queryKey: memoryKeys.outlookArchives,
    queryFn: (): Promise<OutlookMemoryArchive[]> =>
      client("/api/memory/outlook-archives", "archives", {
        fallback: "No se pudo consultar el estado de la importación.",
      }),
    refetchInterval: (query) =>
      query.state.data?.some((archive) => archive.state === "importing")
        ? 2000
        : false,
  });
export const outlookPageQueryOptions = (id: string, page: number) =>
  queryOptions({
    queryKey: memoryKeys.outlookPage(id, page),
    queryFn: (): Promise<OutlookMemoryPage> =>
      client(
        `/api/memory/${encodeURIComponent(id)}/outlook?page=${page}`,
        "outlook",
        {
          fallback: "No se pudieron cargar los correos de esta página.",
        },
      ),
    refetchInterval: (query) =>
      query.state.data?.state === "importing" ? 2000 : false,
  });
export const startOutlookImport = (id: string) =>
  client(`/api/memory/${encodeURIComponent(id)}/outlook`, {
    method: "POST",
    fallback: "No se pudo iniciar la importación de Outlook.",
  });
export const memoriesQueryOptions = () =>
  queryOptions({
    queryKey: memoryKeys.all,
    queryFn: (): Promise<MemoryRecord[]> =>
      client("/api/memory", "memories", {
        fallback: "No se pudo cargar memoria",
      }),
  });
export const memorySourcesQueryOptions = () =>
  queryOptions({
    queryKey: memoryKeys.sources,
    queryFn: (): Promise<MemorySource[]> =>
      client("/api/memory/sources", "sources", {
        fallback: "No se pudo cargar fuentes de memoria",
      }),
    refetchInterval: 15_000,
  });
export const availableMemorySourcesQueryOptions = (id: string) =>
  queryOptions({
    queryKey: memoryKeys.available(id),
    enabled: !!id,
    queryFn: (): Promise<MemorySourceTool[]> =>
      client(
        `/api/memory/sources/available/${encodeURIComponent(id)}`,
        "tools",
        { fallback: "No se pudo cargar acciones de aplicaciones conectadas" },
      ),
  });
export const createMemory = (content: string) =>
  client("/api/memory", {
    method: "POST",
    body: { content },
    fallback: "No se pudo guardar el dato.",
  });
export const updateMemory = (
  id: string,
  input: { content?: string; enabled?: boolean; reviewState?: "confirmed" },
) =>
  client(`/api/memory/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
    fallback: "No se pudo actualizar la memoria",
  });
export const deleteMemory = (id: string) =>
  client(`/api/memory/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: "No se pudo olvidar la memoria.",
  });
export const addMemorySource = (input: {
  agentId: string;
  toolRef: string;
  title: string;
  args: Record<string, unknown>;
}) =>
  client("/api/memory/sources", {
    method: "POST",
    body: input,
    fallback: "No se pudo agregar la fuente.",
  });
export const memorySourceAction = (
  id: string,
  action: "sync" | "remove" | "enable" | "disable",
) =>
  client(
    `/api/memory/sources/${encodeURIComponent(id)}${action === "sync" ? "/sync" : ""}`,
    {
      method:
        action === "sync" ? "POST" : action === "remove" ? "DELETE" : "PATCH",
      ...(action === "enable" || action === "disable"
        ? { body: { enabled: action === "enable" } }
        : {}),
      fallback: "No se pudo modificar la fuente.",
    },
  );

const settleMemory = (queryClient: QueryClient) => () =>
  queryClient.invalidateQueries({ queryKey: memoryKeys.all });

export const createMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: createMemory,
    onSettled: settleMemory(queryClient),
  });
export const updateMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: { content?: string; enabled?: boolean; reviewState?: "confirmed" };
    }) => updateMemory(id, input),
    onSettled: settleMemory(queryClient),
  });
export const deleteMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: deleteMemory,
    onSettled: settleMemory(queryClient),
  });

/** Opt a Bot in to reading one of its connected apps' actions as a memory source. */
export const addMemorySourceMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: addMemorySource,
    onSuccess: settleMemory(queryClient),
  });

/** Sync, remove, enable or disable one memory source. */
export const memorySourceActionMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      sourceId,
      name,
    }: {
      sourceId: string;
      name: "sync" | "remove" | "enable" | "disable";
    }) => memorySourceAction(sourceId, name),
    onSuccess: settleMemory(queryClient),
  });
