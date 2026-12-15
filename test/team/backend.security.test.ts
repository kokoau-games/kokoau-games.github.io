/**
 * Attacks the Team backend the way a visitor, an outsider with an account, a team member and the
 * server itself could. Needs the throwaway database from `supabase/test/run-security-test.sh`;
 * skipped otherwise.
 */
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import {
	acceptInvite,
	chat,
	createTeam,
	listInvites,
	listTeams,
	loadOrCreateMe,
	makeInvite,
	mindmap,
	removeMember,
	revokeInvite,
	roadmap,
	setMyName,
	listMembers,
	type Me,
	type TeamSummary
} from "@/lib/team/api";
import { decryptJSON, derivePasswordKeys, toB64, newTeamKey, type TeamKeyring } from "@/lib/team/crypto";

const API = process.env.KOKOAU_SECURITY_API;
const SECRET = process.env.KOKOAU_SECURITY_JWT_SECRET ?? "";
const DB = process.env.KOKOAU_SECURITY_DB_CONTAINER ?? "";
const suite = describe.skipIf(!API);

const TABLES = [
	"profiles",
	"private_keys",
	"team_creators",
	"teams",
	"team_members",
	"team_keys",
	"invites",
	"roadmap_items",
	"mindmap_nodes",
	"messages",
	"team_files"
] as const;

// Plaintext written during the test; none of it may appear anywhere in the database.
const SECRETS = {
	team: "Night Shift Crew",
	headName: "Captain Zeta",
	memberName: "Builder Quill",
	roadmap: "Ship Ticho demo",
	roadmapNotes: "needs flashlight sounds",
	mind: "Blind creatures idea",
	chatA: "Meet at the warehouse at 9",
	chatB: "Bringing the fuel cans"
};

function b64url(value: object | string): string {
	return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
}

function jwt(sub?: string): string {
	const now = Math.floor(Date.now() / 1000);
	const payload = sub
		? { sub, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600 }
		: { role: "anon", iat: now, exp: now + 3600 };
	const unsigned = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}`;
	return `${unsigned}.${createHmac("sha256", SECRET).update(unsigned).digest("base64url")}`;
}

function client(sub?: string): SupabaseClient {
	return createClient("http://kokoau.test", "anon", {
		accessToken: async () => jwt(sub),
		global: {
			fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input).replace("http://kokoau.test/rest/v1", API ?? ""), init)
		}
	});
}

function sql(query: string): string {
	return execFileSync("docker", ["exec", DB, "psql", "-U", "postgres", "-tAc", query], { encoding: "utf8" }).trim();
}

interface Actor {
	id: string;
	db: SupabaseClient;
	me: Me;
}

async function actor(email: string): Promise<Actor> {
	const id = randomUUID();
	sql(`insert into auth.users (id, email) values ('${id}', '${email}')`);
	const db = client(id);
	const { vaultKey } = await derivePasswordKeys(email, `${email} password`, 1000);
	return { id, db, me: await loadOrCreateMe(db, id, vaultKey) };
}

suite("Team backend security", () => {
	let head: Actor; // creates the team
	let member: Actor; // joins with an invite
	let outsider: Actor; // has an account, never invited
	let late: Actor; // tries to reuse a spent invite
	let teamId: string;
	let headTeam: TeamSummary;
	let memberTeam: TeamSummary;
	let token: string;
	let memberOldRing: TeamKeyring;
	const anon = () => client();

	beforeAll(async () => {
		head = await actor("head@kokoau.test");
		member = await actor("member@kokoau.test");
		outsider = await actor("outsider@kokoau.test");
		late = await actor("late@kokoau.test");
		sql(`insert into public.team_creators (user_id) values ('${head.id}')`);
	}, 60_000);

	it("anonymous visitors cannot read or write any table or call any RPC", async () => {
		for (const table of TABLES) {
			const read = await anon().from(table).select("*");
			expect(read.error, `anon read ${table}`).not.toBeNull();
			const write = await anon().from(table).insert({ id: randomUUID() });
			expect(write.error, `anon write ${table}`).not.toBeNull();
		}
		for (const [fn, args] of [
			["create_team", { p_team: randomUUID(), p_name_enc: "x", p_wrapped_key: "x" }],
			["accept_invite", { p_invite: randomUUID(), p_proof: "00" }],
			["rotate_team_key", { p_team: randomUUID(), p_keys: [] }],
			["remove_member", { p_team: randomUUID(), p_user: randomUUID(), p_keys: [] }]
		] as const) {
			expect((await anon().rpc(fn, args)).error, `anon rpc ${fn}`).not.toBeNull();
		}
	});

	it("internal helper functions are not reachable through the API", async () => {
		for (const fn of ["is_member", "is_head", "shares_team", "rotate_key", "content_guard", "is_creator", "object_team", "file_guard"]) {
			expect((await outsider.db.rpc(fn, { t: randomUUID() })).error, fn).not.toBeNull();
		}
	});

	it("only an approved account can create a team", async () => {
		await expect(createTeam(outsider.db, outsider.me, "Hijack")).rejects.toThrow(/may not create/);
		const forged = await outsider.db.from("team_creators").insert({ user_id: outsider.id });
		expect(forged.error).not.toBeNull();

		teamId = await createTeam(head.db, head.me, SECRETS.team);
		const teams = await listTeams(head.db, head.me);
		expect(teams).toHaveLength(1);
		headTeam = teams[0]!;
		expect(headTeam).toMatchObject({ id: teamId, name: SECRETS.team, role: "head" });
		await setMyName(head.db, head.me, headTeam, SECRETS.headName);
	});

	it("an account cannot overwrite another user's keys or read their private key", async () => {
		const profile = await outsider.db.from("profiles").insert({ id: head.id, public_key: "A".repeat(120) });
		expect(profile.error).not.toBeNull();
		const priv = await outsider.db.from("private_keys").select("*");
		expect(priv.data?.every((r) => r.user_id === outsider.id)).toBe(true);
		const update = await outsider.db.from("profiles").update({ public_key: "B".repeat(120) }).eq("id", head.id).select();
		expect(update.error ?? update.data?.length === 0).toBeTruthy();
	});

	it("invites: wrong secret, guessed id and reused links are refused", async () => {
		token = await makeInvite(head.db, headTeam, 24, 1);
		const [inviteId] = token.split(".");

		await expect(acceptInvite(outsider.db, outsider.me, `${inviteId}.${toB64(newTeamKey())}`)).rejects.toThrow(/invalid or expired/);
		await expect(acceptInvite(outsider.db, outsider.me, `${randomUUID()}.${toB64(newTeamKey())}`)).rejects.toThrow(/invalid or expired/);
		const raw = await outsider.db.rpc("accept_invite", { p_invite: inviteId, p_proof: "not hex" });
		expect(raw.error?.message).toMatch(/invalid or expired/);

		expect(await acceptInvite(member.db, member.me, token)).toBe(teamId);
		await expect(acceptInvite(late.db, late.me, token)).rejects.toThrow(/invalid or expired/);

		memberTeam = (await listTeams(member.db, member.me))[0]!;
		expect(memberTeam).toMatchObject({ id: teamId, name: SECRETS.team, role: "member" });
		memberOldRing = memberTeam.ring;
		await setMyName(member.db, member.me, memberTeam, SECRETS.memberName);
		const names = (await listMembers(head.db, headTeam)).map((m) => m.name).sort();
		expect(names).toEqual([SECRETS.memberName, SECRETS.headName].sort());
	});

	it("members share the roadmap, mind map and chat", async () => {
		const itemId = randomUUID();
		await roadmap.save(head.db, headTeam.ring, { id: itemId, title: SECRETS.roadmap, notes: SECRETS.roadmapNotes, target: "Q1", status: "planned", order: 0 }, true);
		await mindmap.save(member.db, memberTeam.ring, { id: randomUUID(), text: SECRETS.mind, parent: null, x: 0, y: 0, color: "amber" }, true);
		await chat.send(head.db, headTeam.ring, SECRETS.chatA);
		await chat.send(member.db, memberTeam.ring, SECRETS.chatB);

		expect((await roadmap.list(member.db, memberTeam.ring))[0]?.title).toBe(SECRETS.roadmap);
		expect((await mindmap.list(head.db, headTeam.ring))[0]?.text).toBe(SECRETS.mind);
		expect((await chat.list(member.db, memberTeam.ring)).map((m) => m.text)).toEqual([SECRETS.chatA, SECRETS.chatB]);
	});

	it("team files: only members see them, uploads need your own file row, deletes are limited", async () => {
		const objects = (a: Actor) => a.db.schema("storage").from("objects");
		const fileId = randomUUID();
		const name = `${teamId}/${fileId}`;
		// The member stores an (already encrypted) file the way the app does: metadata row, then object.
		expect((await member.db.from("team_files").insert({ id: fileId, team_id: teamId, key_version: 1, payload: "v1.x.y", size_bytes: 100 })).error).toBeNull();
		expect((await objects(member).insert({ bucket_id: "team-files", name })).error).toBeNull();
		expect((await objects(head).select("name").eq("name", name)).data).toHaveLength(1);

		// An outsider sees nothing and cannot upload into the team's folder, not even with a row id it guessed.
		expect((await outsider.db.from("team_files").select("*")).data).toEqual([]);
		expect((await objects(outsider).select("name")).data).toEqual([]);
		expect((await objects(outsider).insert({ bucket_id: "team-files", name: `${teamId}/${randomUUID()}` })).error).not.toBeNull();
		expect((await objects(outsider).insert({ bucket_id: "team-files", name: `${teamId}/${fileId}x` })).error).not.toBeNull();
		expect((await outsider.db.from("team_files").insert({ id: randomUUID(), team_id: teamId, key_version: 1, payload: "v1.x.y", size_bytes: 1 })).error).not.toBeNull();

		// A member cannot upload an object without its own file row, or forge the uploader.
		expect((await objects(member).insert({ bucket_id: "team-files", name: `${teamId}/${randomUUID()}` })).error).not.toBeNull();
		const headFile = randomUUID();
		expect((await head.db.from("team_files").insert({ id: headFile, team_id: teamId, key_version: 1, payload: "v1.x.y", size_bytes: 5 })).error).toBeNull();
		expect((await objects(member).insert({ bucket_id: "team-files", name: `${teamId}/${headFile}` })).error).not.toBeNull();
		expect((await member.db.from("team_files").insert({ id: randomUUID(), team_id: teamId, key_version: 1, payload: "v1.x.y", size_bytes: 5, created_by: head.id })).error).not.toBeNull();
		expect((await member.db.from("team_files").insert({ id: randomUUID(), team_id: teamId, key_version: 1, payload: "v1.x.y", size_bytes: 20_000_000 })).error).not.toBeNull();
		expect((await objects(head).insert({ bucket_id: "team-files", name: `${teamId}/${headFile}` })).error).toBeNull();

		// Nobody overwrites files; a member cannot delete the head's file; the head can delete anyone's.
		await objects(member).update({ name: `${teamId}/${randomUUID()}` }).eq("name", `${teamId}/${headFile}`);
		await objects(member).delete().eq("name", `${teamId}/${headFile}`);
		await member.db.from("team_files").delete().eq("id", headFile);
		expect(sql(`select count(*) from storage.objects where name = '${teamId}/${headFile}'`)).toBe("1");
		expect(sql(`select count(*) from public.team_files where id = '${headFile}'`)).toBe("1");
		await objects(head).delete().eq("name", name);
		expect(sql(`select count(*) from storage.objects where name = '${name}'`)).toBe("0");

		// Other buckets are untouched by these policies (odd names must not break queries).
		sql(`insert into storage.buckets (id, name) values ('other', 'other') on conflict do nothing`);
		expect((await objects(outsider).select("name").eq("bucket_id", "other")).error).toBeNull();
	});

	it("an outsider with an account sees nothing and cannot write into the team", async () => {
		for (const table of TABLES) {
			const { data, error } = await outsider.db.from(table).select("*");
			expect(error, table).toBeNull();
			const foreign = (data ?? []).filter((r) => (r.user_id ?? r.id) !== outsider.id);
			expect(foreign, `outsider sees ${table}`).toEqual([]);
		}
		const id = randomUUID();
		expect((await outsider.db.from("messages").insert({ id, team_id: teamId, key_version: 1, payload: "v1.x.y" })).error).not.toBeNull();
		expect((await outsider.db.from("roadmap_items").insert({ id, team_id: teamId, key_version: 1, payload: "v1.x.y" })).error).not.toBeNull();
		expect((await outsider.db.from("team_members").insert({ team_id: teamId, user_id: outsider.id, role: "head" })).error).not.toBeNull();
		expect((await outsider.db.from("team_keys").insert({ team_id: teamId, user_id: outsider.id, version: 1, wrapped: "w1.a.b.c" })).error).not.toBeNull();
		expect((await outsider.db.from("invites").insert({ id, team_id: teamId, proof_hash: `\\x${"00".repeat(32)}`, wrapped_keys: "x", expires_at: new Date(Date.now() + 3600_000).toISOString() })).error).not.toBeNull();
		expect((await outsider.db.rpc("rotate_team_key", { p_team: teamId, p_keys: [] })).error).not.toBeNull();
		expect((await outsider.db.rpc("remove_member", { p_team: teamId, p_user: member.id, p_keys: [] })).error).not.toBeNull();

		await outsider.db.from("teams").update({ name_enc: "x" }).eq("id", teamId);
		await outsider.db.from("messages").delete().eq("team_id", teamId);
		await outsider.db.from("teams").delete().eq("id", teamId);
		expect(sql(`select count(*) from public.messages where team_id = '${teamId}'`)).toBe("2");
		expect(sql(`select count(*) from public.teams where id = '${teamId}' and name_enc <> 'x'`)).toBe("1");
	});

	it("a member cannot act as the head or as another member", async () => {
		await expect(makeInvite(member.db, memberTeam, 24, 1)).rejects.toThrow();
		expect((await member.db.from("invites").select("*")).data).toEqual([]);
		expect((await member.db.from("team_members").update({ role: "head" }).eq("user_id", member.id)).error?.message).toMatch(/permission denied/);
		expect((await member.db.from("team_members").update({ team_id: randomUUID() }).eq("user_id", member.id)).error?.message).toMatch(/permission denied/);

		expect(sql(`select role from public.team_members where user_id = '${member.id}'`)).toBe("member");
		await member.db.from("team_members").update({ name_enc: "x" }).eq("user_id", head.id);
		await member.db.from("team_members").delete().eq("user_id", head.id);
		await member.db.from("teams").delete().eq("id", teamId);
		await member.db.from("teams").update({ name_enc: "x" }).eq("id", teamId);
		expect(sql(`select count(*) from public.team_members where team_id = '${teamId}' and role = 'head' and coalesce(name_enc, '') <> 'x'`)).toBe("1");
		expect(sql(`select count(*) from public.teams where id = '${teamId}' and name_enc <> 'x'`)).toBe("1");

		const id = randomUUID();
		expect((await member.db.from("messages").insert({ id, team_id: teamId, key_version: 1, payload: "v1.x.y", sender_id: head.id })).error).not.toBeNull();
		expect((await member.db.from("messages").insert({ id, team_id: teamId, key_version: 1, payload: "v1.x.y", created_at: "2020-01-01" })).error).not.toBeNull();
		expect((await member.db.from("messages").update({ payload: "v1.x.y" }).eq("sender_id", head.id)).error).not.toBeNull();
		await member.db.from("messages").delete().eq("sender_id", head.id);
		expect(sql(`select count(*) from public.messages where sender_id = '${head.id}'`)).toBe("1");

		expect((await member.db.from("roadmap_items").update({ team_id: randomUUID() }).eq("team_id", teamId)).error?.message).toMatch(/permission denied/);
		expect((await member.db.from("roadmap_items").insert({ id, team_id: teamId, key_version: 7, payload: "v1.x.y" })).error).not.toBeNull();
		expect((await member.db.from("team_keys").insert({ team_id: teamId, user_id: member.id, version: 9, wrapped: "w1.a.b.c" })).error).not.toBeNull();
		expect((await member.db.from("team_keys").select("user_id")).data?.every((r) => r.user_id === member.id)).toBe(true);

		expect((await member.db.rpc("rotate_team_key", { p_team: teamId, p_keys: [] })).error?.message).toMatch(/only the head/);
		expect((await member.db.rpc("remove_member", { p_team: teamId, p_user: head.id, p_keys: [] })).error?.message).toMatch(/only the head/);
	});

	it("the head cannot leave, un-revoke invites or make long-lived invites", async () => {
		await head.db.from("team_members").delete().eq("user_id", head.id).eq("team_id", teamId);
		expect(sql(`select count(*) from public.team_members where user_id = '${head.id}'`)).toBe("1");

		const second = await makeInvite(head.db, headTeam, 24, 1);
		const secondId = second.split(".")[0]!;
		await revokeInvite(head.db, secondId);
		await head.db.from("invites").update({ revoked: false }).eq("id", secondId);
		expect((await listInvites(head.db, teamId)).find((i) => i.id === secondId)?.revoked).toBe(true);
		await expect(acceptInvite(late.db, late.me, second)).rejects.toThrow(/invalid or expired/);

		await expect(makeInvite(head.db, headTeam, 24 * 30, 1)).rejects.toThrow();
		await expect(makeInvite(head.db, headTeam, 24, 1000)).rejects.toThrow();
		expect((await head.db.from("invites").update({ uses: 0, max_uses: 20 }).eq("team_id", teamId)).error).not.toBeNull();

		const expired = await makeInvite(head.db, headTeam, 1, 5);
		sql(`update public.invites set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = '${expired.split(".")[0]}'`);
		await expect(acceptInvite(late.db, late.me, expired)).rejects.toThrow(/invalid or expired/);
	});

	it("the server stores no plaintext", () => {
		const dump = execFileSync("docker", ["exec", DB, "pg_dump", "-U", "postgres", "--data-only", "--schema=public"], { encoding: "utf8" });
		expect(dump.length).toBeGreaterThan(1000);
		for (const [label, text] of Object.entries(SECRETS)) {
			expect(dump.includes(text), `${label} found in the database`).toBe(false);
		}
		expect(dump).not.toContain("password");
	});

	it("the server cannot swap ciphertexts between rows", async () => {
		const rows = sql(`select id from public.messages where team_id = '${teamId}' order by created_at`).split("\n");
		sql(`update public.messages set payload = (select payload from public.messages where id = '${rows[0]}') where id = '${rows[1]}'`);
		const texts = (await chat.list(member.db, memberTeam.ring)).map((m) => m.text);
		expect(texts).toEqual([SECRETS.chatA]); // the swapped row no longer decrypts and is dropped
	});

	it("a removed member loses access, and new content uses a key they never had", async () => {
		const members = await listMembers(head.db, headTeam);
		await removeMember(head.db, headTeam, members, member.id);

		expect(await listTeams(member.db, member.me)).toEqual([]);
		for (const table of ["teams", "team_members", "roadmap_items", "mindmap_nodes", "messages", "team_keys", "team_files"] as const) {
			const { data } = await member.db.from(table).select("*").eq("team_id", table === "teams" ? undefined : teamId);
			const visible = (data ?? []).filter((r) => (r.team_id ?? r.id) === teamId);
			expect(visible, `removed member sees ${table}`).toEqual([]);
		}
		await expect(acceptInvite(member.db, member.me, token)).rejects.toThrow(/invalid or expired/);

		const refreshed = (await listTeams(head.db, head.me))[0]!;
		expect(refreshed.ring.current).toBe(2);
		await chat.send(head.db, refreshed.ring, "after removal");
		const row = sql(`select id || '|' || key_version || '|' || payload from public.messages where key_version = 2`).split("|");
		await expect(decryptJSON(memberOldRing, "message", row[0]!, { key_version: Number(row[1]), payload: row[2]! })).rejects.toThrow();
		expect(sql(`select count(*) from public.invites where team_id = '${teamId}' and not revoked`)).toBe("0");
	});

	it("chat flooding is throttled", async () => {
		const ring = (await listTeams(head.db, head.me))[0]!.ring;
		let error: unknown;
		for (let i = 0; i < 20 && !error; i++) {
			await chat.send(head.db, ring, `spam ${i}`).catch((e: unknown) => (error = e));
		}
		expect(String(error)).toMatch(/slow down/);
	});

	it("newsletter: anyone can sign up, nobody but a team creator can read the list", async () => {
		expect((await anon().rpc("subscribe", { p_email: " Fan@Example.com ", p_lang: "sk" })).error).toBeNull();
		expect((await anon().rpc("subscribe", { p_email: "fan@example.com" })).error).toBeNull(); // repeat: same answer
		for (const bad of ["no-at-sign", "a@b", "<script>@x.com", "x".repeat(250) + "@example.com"]) {
			expect((await anon().rpc("subscribe", { p_email: bad })).error, bad).not.toBeNull();
		}
		expect(sql(`select email || '|' || lang from public.newsletter`)).toBe("fan@example.com|sk");

		expect((await anon().from("newsletter").select("*")).error).not.toBeNull();
		expect((await outsider.db.from("newsletter").select("*")).error).not.toBeNull();
		expect((await anon().from("newsletter").insert({ email: "x@example.com" })).error).not.toBeNull();
		expect((await anon().rpc("newsletter_export")).error).not.toBeNull();
		expect((await outsider.db.rpc("newsletter_export")).error?.message).toMatch(/not allowed/);
		const list = await head.db.rpc("newsletter_export");
		expect(list.data).toHaveLength(1);

		// Unsubscribing needs the address's own random token.
		await anon().rpc("unsubscribe", { p_token: randomUUID() });
		expect(sql(`select count(*) from public.newsletter`)).toBe("1");
		await anon().rpc("unsubscribe", { p_token: list.data[0].token });
		expect(sql(`select count(*) from public.newsletter`)).toBe("0");
	});

	it("visit counts: anyone can count a page view, only a team creator can read them", async () => {
		for (let i = 0; i < 3; i++) expect((await anon().rpc("track_view", { p_path: "/games/zasah" })).error).toBeNull();
		await anon().rpc("track_view", { p_path: "https://evil.example/x" });
		await anon().rpc("track_view", { p_path: "/<script>" });
		expect(sql(`select string_agg(path || '=' || views, ',') from public.page_views`)).toBe("/games/zasah=3");

		expect((await anon().from("page_views").select("*")).error).not.toBeNull();
		expect((await anon().from("page_views").insert({ path: "/x", views: 999 })).error).not.toBeNull();
		expect((await anon().rpc("site_stats", { p_days: 30 })).error).not.toBeNull();
		expect((await outsider.db.rpc("site_stats", { p_days: 30 })).error?.message).toMatch(/not allowed/);
		expect((await head.db.rpc("site_stats", { p_days: 30 })).data).toEqual([expect.objectContaining({ path: "/games/zasah", views: 3 })]);
	});
});
