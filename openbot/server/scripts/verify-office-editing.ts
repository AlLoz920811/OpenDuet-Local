// Explicit operator validation, on new synthetic private files only. Not a simulated model run.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createAuditStore } from "../src/audit";
import {
  createPolicyStore,
  DEFAULT_ACTION_POLICY,
} from "../src/computer/policy-store";
import { loadConfig } from "../src/config";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { callTool as excel } from "../src/plugins/excel-live";
import { callOfficeTool } from "../src/plugins/google-office-rest";
import { createStoreContext } from "../src/plugins/plugin-store/context";
import { createPluginStore } from "../src/plugins/store";

const config = loadConfig();
const database = createDatabase(config.databaseUrl);
const policies = createPolicyStore(
  config.computer?.policy ?? DEFAULT_ACTION_POLICY,
  database,
);
await policies.load();
const options = {
  brokerProvider: "composio" as const,
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: config.keyEncryptionKey,
  policy: policies.get,
};
const context = createStoreContext(options);
const store = createPluginStore(options);
const directory = new URL("../../output/office-connections/", import.meta.url);
await mkdir(directory, { recursive: true });
const statePath = new URL("editing-validation.json", directory);
let state: Record<string, string | boolean | Record<string, unknown>> = {};
try {
  state = JSON.parse(await readFile(statePath, "utf8"));
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
}
const save = () => writeFile(statePath, JSON.stringify(state, null, 2));
const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};
const actor = { actorId: "dev-local-user", botId: "openduet" };
try {
  if (process.argv[2] === "google") {
    const { row, entry, access } = await context.requireServer("google-drive");
    const { token } = await context.connectionTokenFor(
      row,
      entry,
      actor.actorId,
      access,
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await callOfficeTool({ token }, name, args);
      if (result.isError || result.truncated)
        throw new Error(`${name}: ${result.text}`);
      console.log(JSON.stringify({ tool: name, ok: true }));
      return JSON.parse(result.text);
    };
    if (state.pendingCreation === "presentation" && process.argv[3]) {
      const existing = await call("get_presentation", {
        fileId: process.argv[3],
      });
      assert(
        existing.title === "OpenDuet - prueba Google Slides",
        "La presentación no corresponde a esta prueba",
      );
      state.presentation = existing.presentationId;
      delete state.pendingCreation;
      await save();
    }
    const create = async (
      key: string,
      name: string,
      args: Record<string, unknown>,
      idKey: string,
    ) => {
      if (state[key]) return state[key];
      if (state.pendingCreation)
        throw new Error(
          `Revisa la creación pendiente ${state.pendingCreation} antes de repetir.`,
        );
      state.pendingCreation = key;
      await save();
      const result = await call(name, args);
      state[key] = result[idKey];
      delete state.pendingCreation;
      await save();
      return state[key];
    };
    const folder = await create(
      "folder",
      "create_folder",
      { name: "OpenDuet - validación oficina 2026-11-11" },
      "id",
    );
    const doc = await create(
      "document",
      "create_document",
      { title: "OpenDuet - prueba Google Docs" },
      "documentId",
    );
    const initial = await call("get_document", { fileId: doc });
    if (!JSON.stringify(initial).includes("Documento sintético"))
      await call("batch_update_document", {
        fileId: doc,
        requiredRevisionId: initial.revisionId,
        requests: [
          {
            insertText: {
              location: { index: 1 },
              text: "Validación de Google Docs\nDocumento sintético creado y editado desde OpenDuet.\n",
            },
          },
          {
            updateTextStyle: {
              range: { startIndex: 1, endIndex: 25 },
              textStyle: { bold: true },
              fields: "bold",
            },
          },
        ],
      });
    assert(
      JSON.stringify(await call("get_document", { fileId: doc })).includes(
        "Documento sintético",
      ),
      "Docs no conservó el texto",
    );
    const sheet = await create(
      "spreadsheet",
      "create_spreadsheet",
      { title: "OpenDuet - prueba Google Sheets" },
      "spreadsheetId",
    );
    const meta = await call("get_spreadsheet", { fileId: sheet });
    const page = meta.sheets[0].properties;
    await call("update_sheet_range", {
      fileId: sheet,
      range: `'${page.title}'!A1:B4`,
      values: [
        ["Concepto", "Importe"],
        ["Prueba A", 80],
        ["Prueba B", 120],
        ["Total", "=SUM(B2:B3)"],
      ],
      valueInputOption: "USER_ENTERED",
    });
    await call("batch_update_spreadsheet", {
      fileId: sheet,
      requests: [
        {
          repeatCell: {
            range: {
              sheetId: page.sheetId,
              startRowIndex: 0,
              endRowIndex: 1,
              startColumnIndex: 0,
              endColumnIndex: 2,
            },
            cell: {
              userEnteredFormat: {
                textFormat: { bold: true },
                backgroundColor: { red: 0.9, green: 0.94, blue: 1 },
              },
            },
            fields: "userEnteredFormat",
          },
        },
      ],
    });
    const values = await call("read_sheet_range", {
      fileId: sheet,
      range: `'${page.title}'!A1:B4`,
    });
    assert(Number(values.values[3][1]) === 200, "Sheets no calculó 200");
    const slides = await create(
      "presentation",
      "create_presentation",
      { title: "OpenDuet - prueba Google Slides" },
      "presentationId",
    );
    const deck = await call("get_presentation", { fileId: slides });
    if (!JSON.stringify(deck).includes("openduet_title"))
      await call("batch_update_presentation", {
        fileId: slides,
        requiredRevisionId: deck.revisionId,
        requests: [
          ...(!deck.slides?.length
            ? [
                {
                  createSlide: {
                    objectId: "openduet_slide",
                    slideLayoutReference: { predefinedLayout: "BLANK" },
                  },
                },
              ]
            : []),
          {
            createShape: {
              objectId: "openduet_title",
              shapeType: "TEXT_BOX",
              elementProperties: {
                pageObjectId: deck.slides?.[0]?.objectId ?? "openduet_slide",
                size: {
                  width: { magnitude: 600, unit: "PT" },
                  height: { magnitude: 150, unit: "PT" },
                },
                transform: {
                  scaleX: 1,
                  scaleY: 1,
                  translateX: 55,
                  translateY: 65,
                  unit: "PT",
                },
              },
            },
          },
          {
            insertText: {
              objectId: "openduet_title",
              text: "Validación de Google Slides\nCreado y editado desde OpenDuet",
              insertionIndex: 0,
            },
          },
          {
            updateTextStyle: {
              objectId: "openduet_title",
              textRange: { type: "ALL" },
              style: {
                fontFamily: "Arial",
                fontSize: { magnitude: 28, unit: "PT" },
              },
              fields: "fontFamily,fontSize",
            },
          },
        ],
      });
    assert(
      JSON.stringify(
        await call("get_presentation", { fileId: slides }),
      ).includes("Validación de Google Slides"),
      "Slides no conservó el texto",
    );
    for (const fileId of [doc, sheet, slides])
      await call("move_file", { fileId, parentId: folder });
    const comment = await create(
      "comment",
      "create_comment",
      {
        fileId: doc,
        location: "Párrafo 1",
        quote: "Validación de Google Docs",
        content: "Comentario sintético de validación de OpenDuet.",
      },
      "id",
    );
    if (!state.commentCompleted) {
      await call("reply_comment", {
        fileId: doc,
        commentId: comment,
        content: "Lectura y respuesta comprobadas.",
      });
      await call("resolve_comment", {
        fileId: doc,
        commentId: comment,
        content: "Prueba terminada y resuelta.",
      });
      state.commentCompleted = true;
      await save();
    }
    const comments = await call("list_comments", { fileId: doc });
    assert(
      comments.comments.some(
        (c: { id: string; resolved?: boolean; replies?: unknown[] }) =>
          c.id === comment && c.resolved && (c.replies?.length ?? 0) >= 2,
      ),
      "Comentario no quedó resuelto",
    );
    const copied = await create(
      "copy",
      "copy_file",
      { fileId: doc, name: "OpenDuet - copia de prueba", parentId: folder },
      "id",
    );
    await call("rename_file", {
      fileId: copied,
      name: "OpenDuet - copia verificada",
    });
    const read = await store.callTool({
      ref: "google-drive/get_document",
      args: { fileId: doc },
      ...actor,
    });
    assert(!read.isError, "La lectura del agente falló");
    state.google = {
      verifiedAt: new Date().toISOString(),
      docs: true,
      sheetsFormula: 200,
      slides: true,
      commentsResolved: true,
      driveCopyMoveRename: true,
      agentGrantedRead: true,
      folderUrl: `https://drive.google.com/drive/folders/${folder}`,
    };
    await save();
    console.log(JSON.stringify(state.google));
  } else if (process.argv[2] === "excel") {
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await excel(actor, name, args);
      if (result.isError) throw new Error(`${name}: ${result.text}`);
      console.log(JSON.stringify({ tool: name, ok: true }));
      return JSON.parse(result.text);
    };
    const workbook = process.argv[3];
    if (!workbook?.endsWith("prueba-excel-live.xlsx"))
      throw new Error("Indica solo el libro sintético prueba-excel-live.xlsx");
    const open = await call("list_open_workbooks", {});
    assert(
      open.workbooks.some((w: { workbook: string }) => w.workbook === workbook),
      "El libro de prueba no está abierto",
    );
    const book = open.workbooks.find(
      (w: { workbook: string; sheets: string[] }) => w.workbook === workbook,
    );
    const target = { workbook, sheet: book.sheets[0], range: "A1:B4" };
    const before = await call("read_range", target);
    await call("write_range", {
      ...target,
      expectedHash: before.hash,
      mode: "formulas",
      values: [
        ["Concepto", "Importe"],
        ["Prueba A", 80],
        ["Prueba B", 120],
        ["Total", "=SUM(B2:B3)"],
      ],
    });
    const read = await call("read_range", target);
    assert(read.values[3][1] === 200, "Excel no calculó 200");
    const stale = await excel(actor, "write_range", {
      ...target,
      expectedHash: "0".repeat(64),
      mode: "values",
      values: [
        [1, 2],
        [3, 4],
        [5, 6],
        [7, 8],
      ],
    });
    assert(stale.isError, "Excel no rechazó un hash obsoleto");
    const header = { ...target, range: "A1:B1" };
    const head = await call("read_range", header);
    await call("format_range", {
      ...header,
      expectedHash: head.hash,
      style: { bold: true, fill: "#DDEAF7", autoFit: true },
    });
    await call("recalculate_workbook", { workbook });
    assert(
      (await call("save_workbook", { workbook })).saved,
      "Excel no guardó",
    );
    const granted = await store.callTool({
      ref: "excel-live/read_range",
      args: target,
      ...actor,
    });
    assert(!granted.isError, "Lectura de Excel con permisos falló");
    state.excel = {
      verifiedAt: new Date().toISOString(),
      workbook,
      formulaResult: 200,
      staleWriteRejected: true,
      saved: true,
      agentGrantedRead: true,
    };
    await save();
    console.log(JSON.stringify(state.excel));
  } else throw new Error("Usa google o excel");
} finally {
  await database.$client.close();
}
