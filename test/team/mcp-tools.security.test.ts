/**
 * The Team MCP tools against the throwaway database from `supabase/test/run-security-test.sh`
 * (skipped otherwise): a bot member edits the roadmap and the head sees the same, decrypted.
 */
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { createTeam, listTeams, loadOrCreateMe, makeInvite, roadmap, setMyName, type Me } from "@/lib/team/api";
import { derivePasswordKeys } from "@/lib/team/crypto";

import { TeamTools } from "../../tools/team-mcp/tools.ts";

const API = process.env.KOKOAU_SECURITY_API;
const SECRET = process.env.KOKOAU_SECURITY_JWT_SECRET ?? "";
const DB = process.env.KOKOAU_SECURITY_DB_CONTAINER ?? "";

const b64url = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
function client(sub: string): SupabaseClient {
	const now = Math.floor(Date.now() / 1000);
	const unsigned = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600 })}`;
	const token = `${unsigned}.${createHmac("sha256", SECRET).update(unsigned).digest("base64url")}`;
	return createClient("http://kokoau.test", "anon", {
		accessToken: async () => token,
		global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input).replace("http://kokoau.test/rest/v1", API ?? ""), init) }
	});
}
async function actor(email: string): Promise<{ id: string; db: SupabaseClient; me: Me }> {
	const id = randomUUID();
	execFileSync("docker", ["exec", DB, "psql", "-U", "postgres", "-c", `insert into auth.users (id, email) values ('${id}', '${email}')`]);
	const db = client(id);
	const { vaultKey } = await derivePasswordKeys(email, `${email} pw`, 1000);
	return { id, db, me: await loadOrCreateMe(db, id, vaultKey) };
}

describe.skipIf(!API)("Team MCP tools", () => {
	let tools: TeamTools;
	let head: Awaited<ReturnType<typeof actor>>;

	beforeAll(async () => {
		head = await actor("mcp-head@kokoau.test");
		const bot = await actor("mcp-bot@kokoau.test");
		execFileSync("docker", ["exec", DB, "psql", "-U", "postgres", "-c", `insert into public.team_creators (user_id) values ('${head.id}')`]);
		await createTeam(head.db, head.me, "MCP Crew");
		const headTeam = (await listTeams(head.db, head.me)).find((t) => t.name === "MCP Crew")!;
		await setMyName(head.db, head.me, headTeam, "Boss");
		tools = new TeamTools(bot.db, bot.me);
		await expect(tools.joinTeam("https://example.com/not-an-invite")).rejects.toThrow(/does not look like/);
		const link = `https://kokoau-games.github.io/team#join=${await makeInvite(head.db, headTeam, 1, 1)}`;
		expect(await tools.joinTeam(link)).toEqual({ joined: "MCP Crew" });
		const botTeam = (await listTeams(bot.db, bot.me))[0]!;
		await setMyName(bot.db, bot.me, botTeam, "Claude");
		tools = new TeamTools(bot.db, bot.me);
	}, 60_000);

	it("adds, assigns, moves and deletes milestones that the head can read", async () => {
		const { id } = await tools.roadmapAdd({ title: "Release on Steam", target: "2027", assignee: "boss", due: "2027-06-30" });
		await tools.roadmapAdd({ title: "Fix M870 trigger guard", target: "Godot", assignee: "me" });
		await tools.roadmapUpdate({ id: id.slice(0, 8), status: "in progress" });

		const list = await tools.roadmapList("mcp crew");
		expect(list.map((i) => [i.title, i.status, i.assignee])).toEqual([
			["Fix M870 trigger guard", "planned", "Claude"],
			["Release on Steam", "doing", "Boss"]
		]);
		const headRing = (await listTeams(head.db, head.me))[0]!.ring;
		const seen = await roadmap.list(head.db, headRing);
		expect(seen.find((i) => i.id === id)).toMatchObject({ status: "doing", assignee: head.id, due: "2027-06-30" });

		await expect(tools.roadmapAdd({ title: "x", assignee: "nobody-like-this" })).rejects.toThrow(/No member/);
		await expect(tools.roadmapUpdate({ id, status: "someday" })).rejects.toThrow(/Unknown status/);
		await expect(tools.roadmapAdd({ title: "x", due: "next week" })).rejects.toThrow(/Due date/);
		await tools.roadmapDelete(id);
		expect((await tools.roadmapList()).map((i) => i.title)).toEqual(["Fix M870 trigger guard"]);
	});

	it("reads and writes the chat and the mind map", async () => {
		await tools.chatSend("Hello from Claude");
		expect((await tools.chatRead(5)).at(-1)).toMatchObject({ from: "me", text: "Hello from Claude" });
		const root = await tools.mindmapAdd({ text: "Zásah 2027" });
		await tools.mindmapAdd({ text: "P90", parent: "Zásah 2027" });
		const nodes = await tools.mindmapList();
		expect(nodes.find((n) => n.text === "P90")?.parent).toBe(root.id);
		await tools.mindmapAdd({ text: "Idea", parent: "P90" });
		await expect(tools.mindmapUpdate({ idea: "Zásah 2027", parent: "Idea" })).rejects.toThrow(/under itself/);
		await tools.mindmapUpdate({ idea: "Idea", parent: "Zásah 2027", color: "slate" });
		await tools.mindmapDelete("P90");
		const after = await tools.mindmapList();
		expect(after.map((n) => [n.text, n.parent])).toEqual(expect.arrayContaining([["Idea", root.id]]));
		expect(after).toHaveLength(2);
		expect(await tools.mindmapLayout()).toMatchObject({ ideas: 2, fits: true });
		expect((await tools.members()).map((m) => m.name).sort()).toEqual(["Boss", "Claude"]);
	});
});
