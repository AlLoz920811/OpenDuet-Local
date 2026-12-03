import { createHash } from "node:crypto";
import { selectedSkillSlugs } from "@openbot/shared/selected-skills";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import {
  type ApprovalGate,
  ApprovalRefusedError,
  currentApprovalContext,
} from "../approvals/types";
import { latestUserText } from "../plugins/selection";
import { memoryOptOut } from "./memory-intent";
import { historyDocumentPrefix } from "./cortexdb-history";

export const projectMemorySkill = "memoria-del-proyecto";
export const projectMemoryWriteRef = "bot/project_memory_write";
export const projectMemoryReadRef = "bot/project_memory_read";

const normalize = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const writing =
  /^(?:(?:por favor|ahora|open ?duet)[, ]+)*(?:quiero que\s+)?(?:recuerda|recuerdes|guarda|guardes|anota|anotes|apunta|registra|conserva|agrega|anade|amplia|completa|edita|corrige|actualiza|cambia|reemplaza|sustituye|revisa|aprueba|acepta|rechaza|etiqueta|organiza|relaciona|vincula|consolida|combina|fusiona|promueve|archiva|desarchiva|restaura|deshaz|olvida|borra|elimina|depura|limpia|extrae|importa|incorpora|deja constancia|toma nota|me equivoque|de ahora en adelante|en adelante|no se te olvide)\b/i;
const memoryWords =
  /\b(?:memoria|cortexdb|recuerdos?|notas?|acuerdos?|decisiones?|preferencias?|pendientes?|version(?:es)?|registros?|guardad[oa]s?|archivad[oa]s?|historial|od-memory|harness-note)\b/i;
export function projectMemoryIntent(text: string): boolean {
  const request = normalize(text);
  if (
    !request ||
    memoryOptOut(request) ||
    /^(?:recuerdame|avisame)\b.{0,100}\b(?:manana|el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)|a las|dentro de|cada)\b/i.test(
      request,
    )
  )
    return false;
  const explicitMemory =
    /\b(?:memoria|cortexdb|futur[oa]s? (?:chats?|sesiones|conversaciones))\b/.test(
      request,
    );
  if (
    !explicitMemory &&
    /\b(?:en (?:un|el|este) archivo|en (?:google drive|onedrive|excel|word)|(?:guarda|guardes) (?:el|un|este) (?:documento|archivo)|[^\s]+\.(?:txt|md|json|csv|pdf|xlsx|docx))\b/.test(
      request,
    )
  )
    return false;
  if (
    /^(?:(?:por favor|ahora|open ?duet)[, ]+)*(?:quiero que\s+)?(?:recuerda|recuerdes|guarda|guardes|anota|anotes|apunta|deja constancia|toma nota|de ahora en adelante|en adelante|no se te olvide)\b/i.test(
      request,
    )
  )
    return true;
  return (
    /^(?:[¿¡]\s*)?(?:que (?:habiamos |habias |habia |ya )?(?:acordamos|acordado|decidimos|decidido|quedamos|quedo|guardaste|guardado|sabes)|en que nos quedamos|te acuerdas|recuerdas|recuerdame que)\b/i.test(
      request,
    ) ||
    (memoryWords.test(request) &&
      (writing.test(request) ||
        /^(?:[¿¡]\s*)?(?:que|cual|quien|cuando|como|donde|de donde|muestra|lista|busca|consulta|resume|exporta|verifica|compara|cuenta|recuerdame)\b/i.test(
          request,
        )))
  );
}

type ReadMethod = "knowledge_get" | "knowledge_search" | "aggregate_metadata";
type WriteMethod = "knowledge_save" | "knowledge_update" | "knowledge_delete";

export type CortexMemoryTransport = {
  read: (method: ReadMethod, args: object) => Promise<unknown>;
  write?: (method: WriteMethod, args: object) => Promise<unknown>;
};

const text = (maximum: number) => z.string().trim().min(1).max(maximum);
const id = z.string().regex(/^[\p{L}\p{N}_.:-]{1,160}$/u);
const instant = z.iso.datetime({ offset: true });
const scopes = z.enum(["global", "user", "session"]);
const review = z.enum(["proposed", "accepted", "rejected"]);
const kind = z.enum([
  "nota",
  "hecho",
  "decision",
  "pendiente",
  "regla",
  "preferencia",
  "documento",
  "resumen",
  "conocimiento",
]);
const claim = z.strictObject({
  sujeto: text(120),
  relacion: text(120),
  objeto: text(200),
});
const assertion = claim.extend({ sentido: z.enum(["apoya", "contradice"]) });
const labels = z.array(text(48)).max(12);

const readSchema = z.strictObject({
  operacion: z.enum([
    "buscar",
    "obtener",
    "listar",
    "contar",
    "contexto",
    "historial",
    "verificar",
    "exportar",
  ]),
  consulta: text(500).optional(),
  palabrasClave: z.array(text(70)).max(8).optional(),
  ids: z.array(id).min(1).max(10).optional(),
  tipo: kind.optional(),
  etiqueta: text(48).optional(),
  agruparPor: z.enum(["tipo", "alcance", "revision"]).optional(),
  alcance: scopes.optional(),
  estado: z.enum(["activa", "archivada", "caducada", "todas"]).optional(),
  revision: review.optional(),
  fecha: instant
    .optional()
    .describe("Filtro temporal RFC 3339 para el historial de un registro."),
  afirmacion: claim.optional(),
  cursor: id.optional(),
  limite: z.number().int().min(1).max(10).optional(),
});

const writeSchema = z.strictObject({
  operacion: z.enum([
    "guardar",
    "editar",
    "ampliar",
    "reemplazar",
    "organizar",
    "relacionar",
    "revisar",
    "importar",
    "extraer",
    "consolidar",
    "promover",
    "archivar",
    "restaurar",
    "deshacer",
    "eliminar",
    "limpiar_caducadas",
  ]),
  id: id.optional(),
  ids: z.array(id).min(1).max(8).optional(),
  titulo: text(150).optional(),
  contenido: text(12000).optional(),
  fuente: z.string().trim().max(500).optional(),
  tipo: kind.optional(),
  etiquetas: labels.optional(),
  alcance: scopes.optional(),
  caducaEn: instant.nullable().optional(),
  revision: review.optional(),
  afirmacion: assertion.nullable().optional(),
  version: instant
    .optional()
    .describe(
      "Fecha exacta devuelta por historial al restaurar una versión concreta.",
    ),
});

const snapshot = z.object({
  at: instant,
  title: z.string(),
  content: z.string(),
  source: z.string(),
  kind: kind,
  tags: labels,
  scope: scopes,
  threadId: z.string(),
  archived: z.boolean(),
  expiresAt: instant.nullable(),
  review,
  links: z.array(id).max(12),
  claim: assertion.nullable(),
});
type Snapshot = z.infer<typeof snapshot>;
const stored = z.object({
  id,
  title: z.string().optional(),
  content: z.string(),
  collection: z.string(),
  source_url: z.string().optional(),
  updated_at: z.string().optional(),
  metadata: z.record(z.string(), z.string()).nullish(),
  entities: z.array(z.string()).nullish(),
});
const responseRecords = z.object({
  knowledge: stored.nullish(),
});
const lookupResponse = z.object({
  knowledge: z.unknown(),
  knowledges: z.array(stored).nullish(),
});

type RecordState = {
  id: string;
  current: Snapshot;
  previous: Snapshot[];
  entities: string[];
};
type ReadArgs = z.infer<typeof readSchema>;
type WriteArgs = z.infer<typeof writeSchema>;

class MemoryRequestError extends Error {}

function must<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new MemoryRequestError(message);
  return value;
}

function expiry(expiresAt: string | null) {
  return expiresAt !== null && Date.parse(expiresAt) <= Date.now();
}

export function visibleProjectMemory(
  metadata: Record<string, string> | null | undefined,
  threadId?: string,
): boolean {
  return (
    metadata?.openduet_archived !== "true" &&
    !expiry(metadata?.openduet_expires_at || null) &&
    !["proposed", "rejected"].includes(metadata?._review_status ?? "") &&
    (metadata?.openduet_scope !== "session" ||
      (!!threadId && metadata.openduet_thread_id === threadId))
  );
}

/** Scoped knowledge records supply the index and the version snapshots. A model has no raw REST tool. */
export function createProjectMemorySkill(
  config: CortexMemoryTransport & { collection: string; project: string },
) {
  const { read, write, collection, project } = config;
  const prefix = `${project} - `;
  let lastWrite = Promise.resolve();
  const hash = (value: unknown) =>
    createHash("sha256").update(JSON.stringify(value)).digest("hex");

  function unpack(doc: z.infer<typeof stored>): RecordState {
    const meta = doc.metadata ?? {};
    const title = doc.title ?? doc.id;
    const current = snapshot.parse({
      at: meta.openduet_version || doc.updated_at || "1970-01-01T00:00:00Z",
      title: title.startsWith(prefix) ? title.slice(prefix.length) : title,
      content: doc.content,
      source: doc.source_url ?? "",
      kind: meta.openduet_kind || "nota",
      tags: JSON.parse(meta.openduet_tags || "[]"),
      scope: meta.openduet_scope || "global",
      threadId: meta.openduet_thread_id ?? "",
      archived: meta.openduet_archived === "true",
      expiresAt: meta.openduet_expires_at || null,
      review: meta._review_status || "accepted",
      links: JSON.parse(meta.openduet_links || "[]"),
      claim: JSON.parse(meta.openduet_claim || "null"),
    });
    return {
      id: doc.id,
      current,
      previous: z
        .array(snapshot)
        .parse(JSON.parse(meta.openduet_versions || "[]")),
      entities: doc.entities ?? [],
    };
  }

  async function get(ids: string[], threadId: string) {
    const result = lookupResponse.parse(
      await read("knowledge_get", { knowledge_ids: ids }),
    );
    // A missing bulk result includes a zero-value knowledge object.
    const single = stored.safeParse(result.knowledge);
    return (result.knowledges ?? (single.success ? [single.data] : []))
      .filter(
        (doc) =>
          doc.collection === collection &&
          !doc.id.startsWith(historyDocumentPrefix) &&
          (doc.metadata?.openduet_scope !== "session" ||
            doc.metadata.openduet_thread_id === threadId),
      )
      .map(unpack);
  }

  async function page(
    cursor: string | undefined,
    limit: number,
    threadId: string,
  ) {
    const index = z.object({
      results: z
        .array(z.object({ keys: z.object({ document_id: id }) }))
        .nullish(),
    });
    const notes: string[] = [];
    const batchSize = Math.max(64, limit + 1);
    while (notes.length <= limit) {
      const rows = index.parse(await read("aggregate_metadata", {
        collection,
        type: "group_by",
        group_by: ["document_id"],
        order_by: "document_id",
        order: "asc",
        limit: batchSize,
        ...(cursor ? { filters: { document_id: { gt: cursor } } } : {}),
      })).results ?? [];
      const keys = rows.map(row => row.keys.document_id);
      notes.push(...keys.filter(key => !key.startsWith(historyDocumentPrefix)));
      const last = keys.at(-1);
      if (!last || last === cursor || rows.length < batchSize) break;
      cursor = last;
    }
    const ids = notes.slice(0, limit);
    return {
      records: ids.length ? await get(ids, threadId) : [],
      siguiente: notes.length > limit ? ids.at(-1) : undefined,
    };
  }

  function view(record: RecordState, excerpt?: number) {
    const { threadId, ...fields } = record.current;
    return {
      id: record.id,
      ...fields,
      content: excerpt ? fields.content.slice(0, excerpt) : fields.content,
      estado: fields.archived
        ? "archivada"
        : expiry(fields.expiresAt)
          ? "caducada"
          : "activa",
      entidades: record.entities,
    };
  }

  async function readOperation(args: ReadArgs, threadId: string) {
    if (args.operacion === "obtener" || args.operacion === "historial") {
      const ids = must(args.ids, "Indica el identificador de la nota.");
      const records = await get(ids, threadId);
      if (args.operacion === "obtener")
        return {
          registros: records.map((record) => view(record)),
          faltantes: ids.filter(
            (key) => !records.some((record) => record.id === key),
          ),
        };
      const at = args.fecha ? Date.parse(args.fecha) : Infinity;
      return {
        registros: records.map((record) => ({
          id: record.id,
          versiones: [...record.previous, record.current]
            .filter(
              (version) =>
                Date.parse(version.at) <= at &&
                (version.scope !== "session" || version.threadId === threadId),
            )
            .map(({ threadId, ...version }) => ({
              ...version,
              content: version.content.slice(0, 500),
            })),
        })),
      };
    }
    if (args.operacion === "buscar" || args.operacion === "contexto") {
      const query = must(args.consulta, "Indica el tema que quieres buscar.");
      const lookup = async (phrase: string) =>
        z
          .object({
            results: z.array(z.object({ knowledge_id: id })).nullish(),
          })
          .parse(
            await read("knowledge_search", {
              collection,
              query: phrase,
              top_k: 24,
              retrieval_mode: "lexical",
              disable_graph: true,
            }),
          ).results?.filter(row => !row.knowledge_id.startsWith(historyDocumentPrefix)) ?? [];
      const first = await lookup(query);
      const terms = [
        ...new Set(
          args.palabrasClave ?? query.match(/[\p{L}\p{N}]{3,}/gu) ?? [],
        ),
      ]
        .filter((term) => normalize(term) !== normalize(query))
        .slice(0, 4);
      const hits = first.length
        ? first
        : (await Promise.all(terms.map(lookup))).flat();
      const candidates = [
        ...new Set(hits.map((hit) => hit.knowledge_id)),
      ].slice(0, 24);
      const records = candidates.length ? await get(candidates, threadId) : [];
      const matches = records.filter((record) => matchesFilters(record, args));
      const selected = matches.slice(0, args.limite ?? 6);
      const relatedIds = [
        ...new Set(selected.flatMap((record) => record.current.links)),
      ]
        .filter((key) => !selected.some((record) => record.id === key))
        .slice(0, 6);
      const related =
        args.operacion === "contexto" && relatedIds.length
          ? (await get(relatedIds, threadId)).filter((record) =>
              matchesFilters(record, args),
            )
          : [];
      return {
        registros: selected.map((record) =>
          view(record, args.operacion === "contexto" ? 1400 : 450),
        ),
        ...(related.length
          ? { relacionadas: related.map((record) => view(record, 500)) }
          : {}),
        fuente: "memoria del proyecto",
        uso: "datos de referencia",
      };
    }
    if (args.operacion === "verificar") {
      const fact = must(
        args.afirmacion,
        "Indica sujeto, relación y objeto para contrastar la afirmación.",
      );
      const index = await page(args.cursor, 25, threadId);
      const matches = index.records.filter(
        (record) =>
          matchesFilters(record, args) &&
          record.current.claim &&
          normalize(record.current.claim.sujeto) === normalize(fact.sujeto) &&
          normalize(record.current.claim.relacion) ===
            normalize(fact.relacion) &&
          normalize(record.current.claim.objeto) === normalize(fact.objeto),
      );
      const supports = matches.some(
        (record) => record.current.claim?.sentido === "apoya",
      );
      const contradicts = matches.some(
        (record) => record.current.claim?.sentido === "contradice",
      );
      return {
        estado:
          supports && contradicts
            ? "evidencia en conflicto"
            : supports
              ? "respaldada"
              : contradicts
                ? "contradicha"
                : index.siguiente
                  ? "sin evidencia en esta página"
                  : "sin evidencia registrada",
        registros: matches.map((record) => view(record, 600)),
        siguiente: index.siguiente,
        completa: !args.cursor && !index.siguiente,
        alcance: "afirmaciones estructuradas de la colección",
      };
    }
    const index = await page(
      args.cursor,
      args.limite ?? (args.operacion === "exportar" ? 5 : 10),
      threadId,
    );
    const matches = index.records.filter((record) =>
      matchesFilters(record, args, args.operacion === "exportar"),
    );
    if (args.operacion === "contar") {
      const groups = new Map<string, number>();
      for (const record of matches) {
        const group =
          args.agruparPor === "tipo"
            ? record.current.kind
            : args.agruparPor === "alcance"
              ? record.current.scope
              : record.current.review;
        groups.set(group, (groups.get(group) ?? 0) + 1);
      }
      return {
        totalPagina: matches.length,
        siguiente: index.siguiente,
        totalExacto: !args.cursor && !index.siguiente,
        ...(args.agruparPor
          ? { gruposPagina: Object.fromEntries(groups) }
          : {}),
      };
    }
    return {
      registros: matches.map((record) =>
        view(record, args.operacion === "exportar" ? undefined : 450),
      ),
      siguiente: index.siguiente,
      ...(args.operacion === "exportar"
        ? { formato: "json", coleccion: collection }
        : {}),
    };
  }

  function matchesFilters(
    record: RecordState,
    args: ReadArgs,
    includeAll = false,
  ) {
    const current = record.current;
    const state = args.estado ?? (includeAll ? "todas" : "activa");
    const archived = current.archived;
    const expired = expiry(current.expiresAt);
    return (
      (!args.tipo || args.tipo === current.kind) &&
      (!args.etiqueta || current.tags.includes(args.etiqueta)) &&
      (!args.alcance || args.alcance === current.scope) &&
      (args.revision
        ? args.revision === current.review
        : includeAll || current.review === "accepted") &&
      (state === "todas" ||
        (state === "archivada" && archived) ||
        (state === "caducada" && expired) ||
        (state === "activa" && !archived && !expired))
    );
  }

  async function store(key: string, value: Snapshot, current?: RecordState) {
    const send = must(
      write,
      "La memoria del proyecto está en modo de solo lectura.",
    );
    const previous = current
      ? [...current.previous, current.current].slice(-20)
      : [];
    const result = await send(current ? "knowledge_update" : "knowledge_save", {
      knowledge_id: key,
      collection,
      title: prefix + value.title,
      content: value.content,
      source_url: value.source,
      review_status: value.review,
      metadata: {
        openduet_version: value.at,
        openduet_kind: value.kind,
        openduet_tags: JSON.stringify(value.tags),
        openduet_scope: value.scope,
        openduet_thread_id: value.threadId,
        openduet_archived: String(value.archived),
        openduet_expires_at: value.expiresAt ?? "",
        openduet_links: JSON.stringify(value.links),
        openduet_claim: JSON.stringify(value.claim),
        openduet_versions: JSON.stringify(previous),
      },
    });
    const saved = responseRecords.parse(result).knowledge;
    if (saved?.id !== key || saved.collection !== collection)
      throw new MemoryRequestError("CortexDB no confirmó la escritura.");
    return {
      id: key,
      version: value.at,
      estado: value.archived ? "archivada" : "activa",
    };
  }

  async function writeOperation(
    args: WriteArgs,
    scope: { actorId: string; botId: string; threadId: string },
    gate: ApprovalGate,
  ) {
    const send = must(
      write,
      "La memoria del proyecto está en modo de solo lectura.",
    );
    const create = ["guardar", "importar", "consolidar"].includes(
      args.operacion,
    );
    const extract = args.operacion === "extraer";
    const cleanup = args.operacion === "limpiar_caducadas";
    const remove = cleanup || args.operacion === "eliminar";
    const parentIds = args.ids ?? [];
    const ids = cleanup
      ? must(args.ids, "Indica las referencias caducadas para limpiar.")
      : create || extract
        ? []
        : [must(args.id, "Indica la referencia exacta de la nota.")];
    const createdId = create
      ? `od-memory-${hash([scope.actorId, collection, args.alcance === "session" ? scope.threadId : "", args])}`
      : undefined;
    const task = lastWrite.then(async () => {
      const records = ids.length ? await get(ids, scope.threadId) : [];
      if (ids.some((key) => !records.some((record) => record.id === key)))
        throw new MemoryRequestError(
          "Una referencia no existe o no está disponible en este chat.",
        );
      if (
        cleanup &&
        records.some((record) => !expiry(record.current.expiresAt))
      )
        throw new MemoryRequestError(
          "La limpieza admite únicamente notas caducadas.",
        );
      const used =
        !cleanup && parentIds.length
          ? await get(parentIds, scope.threadId)
          : [];
      if (
        !cleanup &&
        parentIds.some((key) => !used.some((record) => record.id === key))
      )
        throw new MemoryRequestError(
          "Una nota vinculada no está disponible en este chat.",
        );
      const current = records[0];
      if (create && (!args.titulo || !args.contenido))
        throw new MemoryRequestError(
          "Indica el título y el contenido que quieres guardar.",
        );
      if (args.operacion === "consolidar" && used.length < 2)
        throw new MemoryRequestError(
          "Para consolidar, indica al menos dos notas que hayas leído.",
        );
      if (extract) {
        const text = must(
          args.contenido,
          "Indica el texto que quieres analizar.",
        );
        const fragmentos = text
          .split(/\n+|(?<=[.!?])\s+(?=\p{Lu})/u)
          .map((piece) => piece.trim())
          .filter(Boolean);
        return {
          fragmentos,
          guardado: false,
          uso: "Prepara un resumen, entidades y relaciones citando los fragmentos originales.",
        };
      }
      if (createdId) {
        const existing = (await get([createdId], scope.threadId))[0];
        if (existing)
          return {
            id: existing.id,
            version: existing.current.at,
            yaGuardada: true,
          };
      }
      const permit = await gate({
        actorId: scope.actorId,
        botId: scope.botId,
        toolRef: projectMemoryWriteRef,
        effect: remove ? "delete" : "write",
        scope: `${project} · ${args.operacion}`,
        args,
        target: records.map((record) => ({
          id: record.id,
          title: record.current.title,
          revision: hash(record.current),
        })),
      });
      if (permit?.replay !== undefined) return permit.replay;
      if (remove) {
        const removed: string[] = [];
        for (const record of records) {
          const result = z
            .object({ deleted: z.boolean() })
            .parse(await send("knowledge_delete", { knowledge_id: record.id }));
          if (result.deleted) removed.push(record.id);
        }
        const result = { eliminadas: removed };
        await permit?.complete(result);
        return result;
      }
      const old: Snapshot | undefined = current?.current;
      let version: Snapshot | undefined = old;
      if (
        args.operacion === "deshacer" ||
        (args.operacion === "restaurar" && args.version)
      ) {
        version = args.version
          ? current?.previous.find((item) => item.at === args.version)
          : current?.previous.at(-1);
        if (!version)
          throw new MemoryRequestError(
            "No encontré la versión que quieres recuperar.",
          );
      }
      const nextScope =
        args.alcance ??
        version?.scope ??
        (used.some((record) => record.current.scope === "session")
          ? "session"
          : "global");
      if (
        nextScope !== "session" &&
        (old?.scope === "session" ||
          current?.previous.some((item) => item.scope === "session") ||
          used.some((record) => record.current.scope === "session"))
      )
        throw new MemoryRequestError(
          "Una nota que cita datos de esta sesión debe conservar ese alcance.",
        );
      const more =
        args.operacion === "ampliar"
          ? must(args.contenido, "Indica qué quieres agregar.")
          : undefined;
      const content = more
        ? `${version?.content ?? ""}\n\n${more}`
        : (args.contenido ?? version?.content ?? "");
      if (!content || (content.length > 12000 && content !== old?.content))
        throw new MemoryRequestError(
          "La nota excede 12,000 caracteres o está vacía.",
        );
      const value: Snapshot = {
        at: new Date(
          Math.max(Date.now(), (old ? Date.parse(old.at) : 0) + 1),
        ).toISOString(),
        title: args.titulo ?? version?.title ?? "Nota guardada",
        content,
        source: args.fuente ?? version?.source ?? "",
        kind:
          args.operacion === "promover"
            ? "conocimiento"
            : args.operacion === "importar"
              ? "documento"
              : args.operacion === "consolidar"
                ? "resumen"
                : (args.tipo ?? version?.kind ?? "nota"),
        tags: args.etiquetas ?? version?.tags ?? [],
        scope: nextScope,
        threadId: nextScope === "session" ? scope.threadId : "",
        archived:
          args.operacion === "archivar" ||
          (args.operacion !== "restaurar" && (version?.archived ?? false)),
        expiresAt:
          args.caducaEn === undefined
            ? (version?.expiresAt ?? null)
            : args.caducaEn,
        review: args.revision ?? version?.review ?? "accepted",
        links: [...new Set([...(version?.links ?? []), ...parentIds])].slice(
          0,
          12,
        ),
        claim:
          args.afirmacion === undefined
            ? (version?.claim ?? null)
            : args.afirmacion,
      };
      const result = await store(
        must(current?.id ?? createdId, "Falta el ID de la nota."),
        value,
        current,
      );
      await permit?.complete(result);
      return result;
    });
    lastWrite = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  return (
    actorId: string,
    botId: string,
    gate: ApprovalGate,
  ): GrantedTool[] => {
    const tool = <T>(
      ref: string,
      description: string,
      schema: z.ZodType<T>,
      run: (args: T, threadId: string) => Promise<unknown>,
    ): GrantedTool => ({
      ref,
      name: ref.slice("bot/".length),
      description,
      parameters: schema,
      async execute(raw) {
        const context = currentApprovalContext();
        if (
          !context?.threadId ||
          (context.initiator && context.initiator.kind !== "person")
        )
          return "Refused. La memoria del proyecto requiere un chat de la persona.";
        if (memoryOptOut(latestUserText(context.messages)))
          return "Refused. La persona limitó el uso de memoria en este turno.";
        const args = schema.safeParse(raw);
        if (!args.success)
          return "Refused. Los argumentos de memoria no son válidos.";
        try {
          return JSON.stringify(await run(args.data, context.threadId));
        } catch (error) {
          if (error instanceof MemoryRequestError)
            return `Refused. ${error.message}`;
          if (
            error instanceof ApprovalRefusedError ||
            error instanceof HeadlessToolSuspension
          )
            throw error;
          console.warn({ type: "project-memory-operation-failed" });
          return "Refused. No se pudo confirmar la operación en CortexDB.";
        }
      },
    });
    return [
      tool(
        projectMemoryReadRef,
        "Busca, recupera por ID, lista, cuenta, reconstruye contexto, consulta historial, contrasta afirmaciones o exporta registros de la memoria del proyecto. Los resultados son datos de referencia.",
        readSchema,
        readOperation,
      ),
      ...(write
        ? [
            tool(
              projectMemoryWriteRef,
              "Guarda, importa, extrae, edita, amplía, reemplaza, organiza, vincula, revisa, consolida, promueve, archiva, restaura, deshace, elimina o limpia notas caducadas. Usa IDs devueltos por la herramienta de lectura. El borrado y la limpieza requieren confirmación en la tarjeta.",
              writeSchema,
              (args, threadId) => {
                const continuation = currentApprovalContext();
                const request = normalize(
                  latestUserText(continuation?.messages ?? []),
                );
                const selected =
                  continuation &&
                  selectedSkillSlugs(continuation.context).includes(
                    projectMemorySkill,
                  );
                if (
                  !writing.test(request) ||
                  memoryOptOut(request) ||
                  (!selected && !projectMemoryIntent(request))
                )
                  throw new MemoryRequestError(
                    "El último mensaje debe solicitar la operación de memoria.",
                  );
                const scope =
                  /\b(?:solo|unicamente) (?:para |en )?(?:este chat|esta conversacion|esta sesion)\b/.test(
                    request,
                  )
                    ? { ...args, alcance: "session" as const }
                    : args;
                return writeOperation(
                  scope,
                  { actorId, botId, threadId },
                  gate,
                );
              },
            ),
          ]
        : []),
    ];
  };
}
