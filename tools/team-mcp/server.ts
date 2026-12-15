// KOKOAU Team MCP server (stdio). Lets Claude read and edit the team's roadmap, mind map and chat.
//
// It signs in as one Team account, ideally a separate "bot" member the head can remove at any time.
// The account's email and password are read from a file on this computer (never from the chat):
//   %USERPROFILE%\.kokoau-team-mcp.env      KOKOAU_EMAIL=...   KOKOAU_PASSWORD=...
// Build: npm run mcp:build    Run: node tools/team-mcp/dist/server.mjs
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import { loadOrCreateMe } from "../../src/lib/team/api.ts";
import { derivePasswordKeys } from "../../src/lib/team/crypto.ts";

import { TeamTools } from "./tools.ts";

// Public values (the same ones the website ships with).
const DEFAULT_URL = "https://oapubyedockirfvvotia.supabase.co";
const DEFAULT_KEY = "sb_publishable_sLmJxl2msn7qc2DTaFO8ww_aZ4bj4lf";

function readConfig(): Record<string, string> {
	const path = process.env.KOKOAU_MCP_CONFIG ?? join(homedir(), ".kokoau-team-mcp.env");
	let text = "";
	try {
		text = readFileSync(path, "utf8");
	} catch {
		throw new Error(`Missing ${path}. Create it with the lines KOKOAU_EMAIL=... and KOKOAU_PASSWORD=...`);
	}
	const out: Record<string, string> = {};
	for (const line of text.split(/\r?\n/)) {
		const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
		if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
	}
	return out;
}

let tools: Promise<TeamTools> | null = null;

async function signIn(): Promise<TeamTools> {
	const cfg = readConfig();
	const email = (cfg.KOKOAU_EMAIL ?? "").trim().toLowerCase();
	const password = cfg.KOKOAU_PASSWORD ?? "";
	if (!email || !password) throw new Error("KOKOAU_EMAIL or KOKOAU_PASSWORD is empty in the config file.");
	const db = createClient(cfg.KOKOAU_SUPABASE_URL || DEFAULT_URL, cfg.KOKOAU_SUPABASE_KEY || DEFAULT_KEY, {
		auth: { persistSession: false, autoRefreshToken: true }
	});
	const keys = await derivePasswordKeys(email, password);
	const { data, error } = await db.auth.signInWithPassword({ email, password: keys.authPassword });
	if (error || !data.user) throw new Error(`Sign-in failed: ${error?.message ?? "no user"}. Check the email and password in the config file.`);
	return new TeamTools(db, await loadOrCreateMe(db, data.user.id, keys.vaultKey));
}

function session(): Promise<TeamTools> {
	tools ??= signIn().catch((e: unknown) => {
		tools = null; // try again next call
		throw e;
	});
	return tools;
}

function reply(value: unknown) {
	return { content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

async function run<T>(fn: (t: TeamTools) => Promise<T>) {
	try {
		return reply(await fn(await session()));
	} catch (e) {
		return { ...reply(e instanceof Error ? e.message : String(e)), isError: true };
	}
}

const server = new McpServer({ name: "kokoau-team", version: "1.0.0" });
const team = z.string().optional().describe("Team name; omit to use the first team");

server.registerTool(
	"join_team",
	{ description: "Join a team with an invite link the head created (https://kokoau-games.github.io/team#join=...).", inputSchema: { link: z.string() } },
	({ link }) => run((t) => t.joinTeam(link))
);

server.registerTool("list_teams", { description: "List the KOKOAU teams this account is in." }, () => run((t) => t.listTeams()));

server.registerTool(
	"list_members",
	{ description: "List the members of a team (names and roles).", inputSchema: { team } },
	({ team: tn }) => run(async (t) => (await t.members(tn)).map((m) => ({ name: m.name, role: m.role })))
);

server.registerTool(
	"roadmap_list",
	{ description: "List all roadmap milestones with id, title, status (planned/doing/done), target, notes, assignee and due date.", inputSchema: { team } },
	({ team: tn }) => run((t) => t.roadmapList(tn))
);

const milestoneFields = {
	target: z.string().optional().describe('Short target, e.g. "2027" or "v1.2"'),
	notes: z.string().optional(),
	status: z.string().optional().describe("planned, doing or done"),
	assignee: z.string().optional().describe('"me", a member name, or "" for nobody'),
	due: z.string().optional().describe("Due date yyyy-mm-dd, or empty to clear"),
	team
};

server.registerTool(
	"roadmap_add",
	{ description: "Add a milestone to the roadmap.", inputSchema: { title: z.string(), ...milestoneFields } },
	(input) => run((t) => t.roadmapAdd(input))
);

server.registerTool(
	"roadmap_update",
	{
		description: "Change a milestone: move it between columns (status), rename it, assign it, set a due date or notes. Fields left out stay as they are.",
		inputSchema: { id: z.string().describe("Milestone id (or its first characters) from roadmap_list"), title: z.string().optional(), ...milestoneFields }
	},
	(input) => run((t) => t.roadmapUpdate(input))
);

server.registerTool(
	"roadmap_delete",
	{ description: "Delete a milestone for the whole team.", inputSchema: { id: z.string(), team } },
	({ id, team: tn }) => run((t) => t.roadmapDelete(id, tn))
);

server.registerTool(
	"mindmap_list",
	{ description: "List the mind map ideas with their parent ids.", inputSchema: { team } },
	({ team: tn }) => run((t) => t.mindmapList(tn))
);

server.registerTool(
	"mindmap_add",
	{
		description: "Add an idea to the mind map, optionally under a parent idea (id or exact text).",
		inputSchema: { text: z.string(), parent: z.string().optional(), color: z.enum(["amber", "coral", "teal", "violet", "slate"]).optional(), team }
	},
	(input) => run((t) => t.mindmapAdd(input))
);

const color = z.enum(["amber", "coral", "teal", "violet", "slate"]);

server.registerTool(
	"mindmap_update",
	{
		description: 'Rename or recolor an idea, or move it under another idea (parent "" makes it a root). Ideas can be named by id or exact text.',
		inputSchema: { idea: z.string(), text: z.string().optional(), color: color.optional(), parent: z.string().optional(), team }
	},
	(input) => run((t) => t.mindmapUpdate(input))
);

server.registerTool(
	"mindmap_delete",
	{ description: "Delete an idea for the whole team; its children move up one level.", inputSchema: { idea: z.string(), team } },
	({ idea, team: tn }) => run((t) => t.mindmapDelete(idea, tn))
);

server.registerTool(
	"mindmap_layout",
	{ description: "Tidy the mind map: every tree laid out left to right, trees stacked from the top. Run after adding or moving ideas.", inputSchema: { team } },
	({ team: tn }) => run((t) => t.mindmapLayout(tn))
);

server.registerTool(
	"chat_read",
	{ description: "Read the latest team chat messages.", inputSchema: { limit: z.number().int().min(1).max(200).optional(), team } },
	({ limit, team: tn }) => run((t) => t.chatRead(limit ?? 30, tn))
);

server.registerTool(
	"chat_send",
	{ description: "Send a message to the team chat as this account. Only when the user asked for it.", inputSchema: { text: z.string(), team } },
	({ text, team: tn }) => run((t) => t.chatSend(text, tn))
);

await server.connect(new StdioServerTransport());
