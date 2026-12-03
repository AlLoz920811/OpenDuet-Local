import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import type { AzureSkill } from "./azure";
import { terraformEnabled } from "./terraform";
import { awsSkillFile, catalogAwsVersion, installedAwsVersion } from "./aws-skill-sync";

const read = z.strictObject({
  skill: z.string().regex(/^[a-z0-9-]{2,39}$/),
  file: z.string().regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.md$/).default("SKILL.md"),
  offset: z.number().int().min(0).default(0),
});
const list = z.strictObject({ skill: z.string().regex(/^[a-z0-9-]{2,39}$/).optional() });
const search = z.strictObject({ query: z.string().trim().min(2).max(400) });

export function createAwsToolkitTools(
  scope: { ownerId: string; botId: string },
  skills: () => Promise<AzureSkill[]>,
  env = process.env,
): HeadlessTool[] {
  const exe = env.OPENDUET_AWS_TOOLKIT_UVX;
  const root = env.OPENDUET_AWS_SKILLS_DIR;
  const profile = env.OPENDUET_AWS_TOOLKIT_PROFILE;
  if (!terraformEnabled(scope.ownerId, scope.botId, env) || !exe || !isAbsolute(exe)
      || !root || !isAbsolute(root) || !profile || !/^[a-zA-Z0-9_-]{1,64}$/.test(profile)) return [];
  const granted = async () => (await skills()).filter(s => s.slug === "awstk-" + s.title);
  return [{
    definition: { name: "aws_toolkit_list", description: "Read installed AWS Toolkit versions and catalog sync status. Set skill for a single result. totalAssigned counts all granted AWS skills.", parameters: z.toJSONSchema(list) },
    execute: async raw => {
      const { skill } = list.parse(raw);
      const all = await granted();
      const selected = skill ? all.filter(s => s.title === skill) : all;
      const rows = await Promise.all(selected.map(async item => {
        const installed = await installedAwsVersion(root, item.title).catch(() => null);
        const catalog = catalogAwsVersion(item);
        return { name: item.title, summary: item.summary, version: installed, catalogVersion: catalog,
          synchronized: installed !== null && installed === catalog };
      }));
      return { totalAssigned: all.length, skills: rows };
    },
  }, {
    definition: { name: "aws_toolkit_read", description: "Read a page from a granted AWS skill or a Markdown reference in that skill. Offset counts characters.", parameters: z.toJSONSchema(read) },
    execute: async raw => {
      const { skill, file, offset } = read.parse(raw);
      const item = (await granted()).find(s => s.title === skill);
      if (!item) throw new Error("Esta habilidad no está asignada.");
      const version = await installedAwsVersion(root, skill);
      const text = await awsSkillFile(root, skill, file);
      if (version !== await installedAwsVersion(root, skill)) throw new Error("La habilidad se está actualizando.");
      const page = text.slice(offset, offset + 8000);
      return { skill, version, synchronized: version === catalogAwsVersion(item), file, text: page,
        nextOffset: offset + page.length < text.length ? offset + page.length : null };
    },
  }, {
    definition: { name: "aws_toolkit_search", description: "Search official AWS documentation using the authenticated AWS Agent Toolkit. Returns public documentation only.", parameters: z.toJSONSchema(search) },
    execute: async (raw, { signal }) => {
      const { query } = search.parse(raw);
      if (!(await granted()).length) throw new Error("No hay habilidades de AWS asignadas.");
      const transport = new StdioClientTransport({
        command: exe, args: ["mcp-proxy-for-aws-cli@latest", "https://aws-mcp.us-east-1.api.aws/mcp", "--metadata", "INSTALL_SOURCE=aws-cli"],
        env: { AWS_MCP_PROXY_PROFILES: profile, ...(env.OPENDUET_AWS_PROXY_PYTHONPATH ? { PYTHONPATH: env.OPENDUET_AWS_PROXY_PYTHONPATH } : {}) },
        stderr: "pipe",
      });
      transport.stderr?.on("data", () => {});
      const client = new Client({ name: "openduet-infraestructura", version: "1.0.0" });
      try {
        signal.throwIfAborted();
        await client.connect(transport, { signal, timeout: 45000 });
        const result = await client.callTool({ name: "aws___search_documentation", arguments: { search_phrase: query, limit: 3 } }, undefined, { signal, timeout: 30000 });
        if (result.isError || !Array.isArray(result.content)) throw new Error("La búsqueda de AWS no se completó.");
        const block = result.content.find(item => item.type === "text" && typeof item.text === "string");
        if (!block) throw new Error("AWS no devolvió documentación.");
        const response = z.object({ content: z.object({ result: z.array(z.object({
          title: z.string(), url: z.string().url(), context: z.string().optional(),
        })) }) }).parse(JSON.parse(String(block.text)));
        return { results: response.content.result.slice(0, 3).map(doc => ({
          title: doc.title, url: doc.url, excerpt: doc.context?.slice(0, 1400),
        })) };
      } finally {
        await client.close();
        await transport.close();
      }
    },
  }];
}
