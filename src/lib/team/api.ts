/**
 * Data access for the Team area. Every function encrypts before writing and decrypts after reading,
 * so the rest of the UI only ever handles plaintext in memory.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
	buildKeyring,
	createInvite,
	createUserKeys,
	decryptJSON,
	encryptJSON,
	newTeamKey,
	openInviteToken,
	readInviteKeys,
	teamKeyAad,
	unlockPrivateKey,
	unwrapForMe,
	wrapForUser,
	type TeamKeyring
} from "./crypto";

type Bytes = Uint8Array<ArrayBuffer>;

export interface Me {
	id: string;
	privateKey: CryptoKey;
	publicKey: string;
}

export interface TeamSummary {
	id: string;
	name: string;
	role: "head" | "member";
	ring: TeamKeyring;
}

export interface Member {
	userId: string;
	role: "head" | "member";
	name: string;
	joinedAt: string;
}

export type RoadmapStatus = "planned" | "doing" | "done";
export interface RoadmapItem {
	id: string;
	title: string;
	notes: string;
	target: string;
	status: RoadmapStatus;
	order: number;
	updatedAt: string;
}

export interface MindNode {
	id: string;
	text: string;
	parent: string | null;
	x: number;
	y: number;
	color: string;
}

export interface ChatMessage {
	id: string;
	senderId: string | null;
	text: string;
	createdAt: string;
}

export interface InviteInfo {
	id: string;
	expiresAt: string;
	maxUses: number;
	uses: number;
	revoked: boolean;
}

function fail(error: { message: string } | null): void {
	if (error) throw new Error(error.message);
}

/** `<key version>~<sealed payload>`, for columns without their own key_version. */
async function sealField(ring: TeamKeyring, kind: string, rowId: string, value: unknown): Promise<string> {
	const sealed = await encryptJSON(ring, kind, rowId, value);
	return `${sealed.key_version}~${sealed.payload}`;
}

async function openField<T>(ring: TeamKeyring, kind: string, rowId: string, field: string): Promise<T> {
	const [version, payload] = field.split("~");
	return decryptJSON<T>(ring, kind, rowId, { key_version: Number(version), payload: payload ?? "" });
}

// ------------------------------------------------------------------------------------------------
// Account keys
// ------------------------------------------------------------------------------------------------

/** Loads the user's key pair, creating it on the first sign-in. */
export async function loadOrCreateMe(db: SupabaseClient, userId: string, vaultKey: CryptoKey): Promise<Me> {
	const { data: priv, error } = await db.from("private_keys").select("enc_private_key").eq("user_id", userId).maybeSingle();
	fail(error);
	const { data: profile, error: profileError } = await db.from("profiles").select("public_key").eq("id", userId).maybeSingle();
	fail(profileError);

	if (priv && profile) {
		try {
			return { id: userId, publicKey: profile.public_key, privateKey: await unlockPrivateKey(vaultKey, priv.enc_private_key) };
		} catch {
			throw new Error("Could not unlock your keys. Was the password changed outside this page?");
		}
	}

	const keys = await createUserKeys(vaultKey);
	if (!profile) {
		const { error: e } = await db.from("profiles").insert({ id: userId, public_key: keys.publicKey });
		fail(e);
	}
	if (!priv) {
		const { error: e } = await db.from("private_keys").insert({ user_id: userId, enc_private_key: keys.encPrivateKey });
		fail(e);
	}
	return { id: userId, publicKey: keys.publicKey, privateKey: keys.privateKey };
}

export async function canCreateTeams(db: SupabaseClient, me: Me): Promise<boolean> {
	const { data, error } = await db.from("team_creators").select("user_id").eq("user_id", me.id).maybeSingle();
	fail(error);
	return Boolean(data);
}

// ------------------------------------------------------------------------------------------------
// Teams
// ------------------------------------------------------------------------------------------------

async function myKeyring(db: SupabaseClient, me: Me, teamId: string): Promise<TeamKeyring> {
	const { data, error } = await db.from("team_keys").select("version, wrapped").eq("team_id", teamId).eq("user_id", me.id);
	fail(error);
	const raw = new Map<number, Bytes>();
	for (const row of data ?? []) {
		raw.set(row.version, await unwrapForMe(row.wrapped, me.privateKey, teamKeyAad(teamId, row.version, me.id)));
	}
	return buildKeyring(teamId, raw);
}

export async function listTeams(db: SupabaseClient, me: Me): Promise<TeamSummary[]> {
	const { data, error } = await db
		.from("team_members")
		.select("role, teams!team_members_team_id_fkey(id, name_enc)")
		.eq("user_id", me.id);
	fail(error);
	const teams: TeamSummary[] = [];
	for (const row of (data ?? []) as unknown as { role: "head" | "member"; teams: { id: string; name_enc: string } | null }[]) {
		if (!row.teams) continue;
		const ring = await myKeyring(db, me, row.teams.id);
		let name = "(unreadable name)";
		try {
			name = await openField<string>(ring, "team-name", row.teams.id, row.teams.name_enc);
		} catch {
			/* keep placeholder */
		}
		teams.push({ id: row.teams.id, name, role: row.role, ring });
	}
	return teams;
}

export async function createTeam(db: SupabaseClient, me: Me, name: string): Promise<string> {
	const teamId = globalThis.crypto.randomUUID();
	const key = newTeamKey();
	const ring = await buildKeyring(teamId, new Map([[1, key]]));
	const { error } = await db.rpc("create_team", {
		p_team: teamId,
		p_name_enc: await sealField(ring, "team-name", teamId, name),
		p_wrapped_key: await wrapForUser(key, me.publicKey, teamKeyAad(teamId, 1, me.id))
	});
	fail(error);
	return teamId;
}

export async function renameTeam(db: SupabaseClient, team: TeamSummary, name: string): Promise<void> {
	const { error } = await db.from("teams").update({ name_enc: await sealField(team.ring, "team-name", team.id, name) }).eq("id", team.id);
	fail(error);
}

export async function deleteTeam(db: SupabaseClient, teamId: string): Promise<void> {
	const { error } = await db.from("teams").delete().eq("id", teamId);
	fail(error);
}

// ------------------------------------------------------------------------------------------------
// Members and keys
// ------------------------------------------------------------------------------------------------

export async function listMembers(db: SupabaseClient, team: TeamSummary): Promise<Member[]> {
	const { data, error } = await db.from("team_members").select("user_id, role, name_enc, joined_at").eq("team_id", team.id).order("joined_at");
	fail(error);
	const members: Member[] = [];
	for (const row of data ?? []) {
		let name = row.role === "head" ? "Head of the team" : "Member";
		if (row.name_enc) {
			try {
				name = await openField<string>(team.ring, `member-name|${row.user_id}`, team.id, row.name_enc);
			} catch {
				/* keep default */
			}
		}
		members.push({ userId: row.user_id, role: row.role, name, joinedAt: row.joined_at });
	}
	return members;
}

export async function setMyName(db: SupabaseClient, me: Me, team: TeamSummary, name: string): Promise<void> {
	const { error } = await db
		.from("team_members")
		.update({ name_enc: await sealField(team.ring, `member-name|${me.id}`, team.id, name) })
		.eq("team_id", team.id)
		.eq("user_id", me.id);
	fail(error);
}

/** A fresh team key, wrapped for each listed member's public key. */
async function newKeyFor(db: SupabaseClient, team: TeamSummary, userIds: string[]): Promise<{ user_id: string; wrapped: string }[]> {
	const { data, error } = await db.from("profiles").select("id, public_key").in("id", userIds);
	fail(error);
	const key = newTeamKey();
	const version = team.ring.current + 1;
	const out = [];
	for (const userId of userIds) {
		const profile = (data ?? []).find((p) => p.id === userId);
		if (!profile) throw new Error("A member has no public key");
		out.push({ user_id: userId, wrapped: await wrapForUser(key, profile.public_key, teamKeyAad(team.id, version, userId)) });
	}
	return out;
}

export async function removeMember(db: SupabaseClient, team: TeamSummary, members: Member[], userId: string): Promise<void> {
	const remaining = members.filter((m) => m.userId !== userId).map((m) => m.userId);
	const { error } = await db.rpc("remove_member", { p_team: team.id, p_user: userId, p_keys: await newKeyFor(db, team, remaining) });
	fail(error);
}

export async function rotateKey(db: SupabaseClient, team: TeamSummary, members: Member[]): Promise<void> {
	const { error } = await db.rpc("rotate_team_key", { p_team: team.id, p_keys: await newKeyFor(db, team, members.map((m) => m.userId)) });
	fail(error);
}

export async function leaveTeam(db: SupabaseClient, me: Me, teamId: string): Promise<void> {
	const { error } = await db.from("team_members").delete().eq("team_id", teamId).eq("user_id", me.id);
	fail(error);
}

// ------------------------------------------------------------------------------------------------
// Invites
// ------------------------------------------------------------------------------------------------

export async function makeInvite(db: SupabaseClient, team: TeamSummary, hours: number, maxUses: number): Promise<string> {
	const invite = await createInvite(team.ring);
	const { error } = await db.from("invites").insert({
		id: invite.id,
		team_id: team.id,
		proof_hash: invite.proofHash,
		wrapped_keys: invite.wrappedKeys,
		expires_at: new Date(Date.now() + hours * 3600_000).toISOString(),
		max_uses: maxUses
	});
	fail(error);
	return invite.token;
}

export async function listInvites(db: SupabaseClient, teamId: string): Promise<InviteInfo[]> {
	const { data, error } = await db
		.from("invites")
		.select("id, expires_at, max_uses, uses, revoked")
		.eq("team_id", teamId)
		.order("created_at", { ascending: false });
	fail(error);
	return (data ?? []).map((r) => ({ id: r.id, expiresAt: r.expires_at, maxUses: r.max_uses, uses: r.uses, revoked: r.revoked }));
}

export async function revokeInvite(db: SupabaseClient, inviteId: string): Promise<void> {
	const { error } = await db.from("invites").update({ revoked: true }).eq("id", inviteId);
	fail(error);
}

/** Joins the team behind an invite token and stores its keys for this user. Returns the team id. */
export async function acceptInvite(db: SupabaseClient, me: Me, token: string): Promise<string> {
	const invite = await openInviteToken(token);
	const { data, error } = await db.rpc("accept_invite", { p_invite: invite.id, p_proof: invite.proof });
	fail(error);
	const row = (data as { team_id: string; wrapped_keys: string }[] | null)?.[0];
	if (!row) throw new Error("Invalid or expired invite");
	const keys = await readInviteKeys(invite, row.team_id, row.wrapped_keys);

	const { data: existing, error: existingError } = await db.from("team_keys").select("version").eq("team_id", row.team_id).eq("user_id", me.id);
	fail(existingError);
	const have = new Set((existing ?? []).map((r) => r.version));
	const rows = [];
	for (const [version, raw] of keys) {
		if (have.has(version)) continue;
		rows.push({ team_id: row.team_id, user_id: me.id, version, wrapped: await wrapForUser(raw, me.publicKey, teamKeyAad(row.team_id, version, me.id)) });
	}
	if (rows.length > 0) {
		const { error: e } = await db.from("team_keys").insert(rows);
		fail(e);
	}
	return row.team_id;
}

// ------------------------------------------------------------------------------------------------
// Roadmap, mind map, chat
// ------------------------------------------------------------------------------------------------

type ContentTable = "roadmap_items" | "mindmap_nodes";
const KIND: Record<ContentTable, string> = { roadmap_items: "roadmap", mindmap_nodes: "mindmap" };

async function listContent<T>(db: SupabaseClient, table: ContentTable, ring: TeamKeyring): Promise<(T & { id: string; updatedAt: string })[]> {
	const { data, error } = await db.from(table).select("id, key_version, payload, updated_at").eq("team_id", ring.teamId);
	fail(error);
	const out = [];
	for (const row of data ?? []) {
		try {
			const value = await decryptJSON<T>(ring, KIND[table], row.id, row);
			out.push({ ...value, id: row.id, updatedAt: row.updated_at });
		} catch {
			/* skip rows that do not decrypt (tampered or from an unknown key) */
		}
	}
	return out;
}

async function saveContent(db: SupabaseClient, table: ContentTable, ring: TeamKeyring, id: string, value: object, isNew: boolean): Promise<void> {
	const sealed = await encryptJSON(ring, KIND[table], id, value);
	const { error } = isNew
		? await db.from(table).insert({ id, team_id: ring.teamId, ...sealed })
		: await db.from(table).update(sealed).eq("id", id);
	fail(error);
}

async function deleteContent(db: SupabaseClient, table: ContentTable | "messages", id: string): Promise<void> {
	const { error } = await db.from(table).delete().eq("id", id);
	fail(error);
}

export const roadmap = {
	list: (db: SupabaseClient, ring: TeamKeyring) => listContent<Omit<RoadmapItem, "id" | "updatedAt">>(db, "roadmap_items", ring),
	save: (db: SupabaseClient, ring: TeamKeyring, item: Omit<RoadmapItem, "updatedAt">, isNew: boolean) => {
		const { id, title, notes, target, status, order } = item;
		return saveContent(db, "roadmap_items", ring, id, { title, notes, target, status, order }, isNew);
	},
	remove: (db: SupabaseClient, id: string) => deleteContent(db, "roadmap_items", id)
};

export const mindmap = {
	list: (db: SupabaseClient, ring: TeamKeyring) => listContent<Omit<MindNode, "id">>(db, "mindmap_nodes", ring),
	save: (db: SupabaseClient, ring: TeamKeyring, node: MindNode, isNew: boolean) => {
		const { id, text, parent, x, y, color } = node;
		return saveContent(db, "mindmap_nodes", ring, id, { text, parent, x, y, color }, isNew);
	},
	remove: (db: SupabaseClient, id: string) => deleteContent(db, "mindmap_nodes", id)
};

export async function decryptMessage(
	ring: TeamKeyring,
	row: { id: string; key_version: number; payload: string; sender_id: string | null; created_at: string }
): Promise<ChatMessage | null> {
	try {
		const { text } = await decryptJSON<{ text: string }>(ring, "message", row.id, row);
		return { id: row.id, senderId: row.sender_id, text, createdAt: row.created_at };
	} catch {
		return null;
	}
}

export const chat = {
	async list(db: SupabaseClient, ring: TeamKeyring, limit = 200): Promise<ChatMessage[]> {
		const { data, error } = await db
			.from("messages")
			.select("id, key_version, payload, sender_id, created_at")
			.eq("team_id", ring.teamId)
			.order("created_at", { ascending: false })
			.limit(limit);
		fail(error);
		const out: ChatMessage[] = [];
		for (const row of (data ?? []).reverse()) {
			const message = await decryptMessage(ring, row);
			if (message) out.push(message);
		}
		return out;
	},
	async send(db: SupabaseClient, ring: TeamKeyring, text: string): Promise<void> {
		const id = globalThis.crypto.randomUUID();
		const sealed = await encryptJSON(ring, "message", id, { text });
		const { error } = await db.from("messages").insert({ id, team_id: ring.teamId, ...sealed });
		fail(error);
	},
	remove: (db: SupabaseClient, id: string) => deleteContent(db, "messages", id)
};
