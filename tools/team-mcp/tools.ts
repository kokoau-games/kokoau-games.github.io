// What the KOKOAU Team MCP server can do, on top of the same end-to-end encrypted API the website
// uses. Everything is decrypted and encrypted here, on the user's own computer.
import type { SupabaseClient } from "@supabase/supabase-js";

import {
	acceptInvite,
	chat,
	listMembers,
	listTeams,
	mindmap,
	roadmap,
	type Me,
	type MindNode,
	type Member,
	type RoadmapItem,
	type RoadmapStatus,
	type TeamSummary
} from "../../src/lib/team/api.ts";

const STATUS: Record<string, RoadmapStatus> = {
	planned: "planned",
	todo: "planned",
	doing: "doing",
	"in progress": "doing",
	in_progress: "doing",
	done: "done"
};

// Must match src/components/team/MindmapView.tsx.
const NODE_W = 180;
const NODE_H = 48;
const CANVAS_W = 2400;
const CANVAS_H = 1400;
const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, 0), max));

export function parseStatus(value: string | undefined): RoadmapStatus | undefined {
	if (value === undefined) return undefined;
	const s = STATUS[value.trim().toLowerCase()];
	if (!s) throw new Error(`Unknown status "${value}". Use planned, doing or done.`);
	return s;
}

export class TeamTools {
	constructor(
		private readonly db: SupabaseClient,
		private readonly me: Me
	) {}

	private async teams(): Promise<TeamSummary[]> {
		return listTeams(this.db, this.me);
	}

	/** The named team, or the only/first one when no name is given. */
	async team(name?: string): Promise<TeamSummary> {
		const all = await this.teams();
		if (all.length === 0) throw new Error("This account is not in any team yet. Ask the head of the team for an invite.");
		if (!name) return all[0]!;
		const found = all.find((t) => t.name.toLowerCase() === name.trim().toLowerCase());
		if (!found) throw new Error(`No team called "${name}". Teams: ${all.map((t) => t.name).join(", ")}`);
		return found;
	}

	/** Join a team with an invite link (or just the part after #join=). */
	async joinTeam(link: string) {
		const token = decodeURIComponent(link.trim().replace(/^.*#join=/, ""));
		if (!/^[0-9a-f-]{36}\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("That does not look like a KOKOAU invite link.");
		const teamId = await acceptInvite(this.db, this.me, token);
		const team = (await this.teams()).find((t) => t.id === teamId);
		return { joined: team?.name ?? teamId };
	}

	async listTeams() {
		return (await this.teams()).map((t) => ({ name: t.name, role: t.role }));
	}

	async members(teamName?: string): Promise<Member[]> {
		return listMembers(this.db, await this.team(teamName));
	}

	/** "me", a member's name (case-insensitive) or "" for nobody -> user id. */
	private assignee(value: string | undefined, members: Member[]): string | undefined {
		if (value === undefined) return undefined;
		const v = value.trim().toLowerCase();
		if (v === "" || v === "nobody" || v === "none") return "";
		if (v === "me") return this.me.id;
		const m = members.find((x) => x.name.toLowerCase() === v) ?? members.find((x) => x.name.toLowerCase().includes(v));
		if (!m) throw new Error(`No member called "${value}". Members: ${members.map((x) => x.name).join(", ")}`);
		return m.userId;
	}

	private static checkDue(due: string | undefined): string | undefined {
		if (due === undefined || due === "") return due;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error("Due date must look like 2027-03-31.");
		return due;
	}

	async roadmapList(teamName?: string) {
		const team = await this.team(teamName);
		const [items, members] = await Promise.all([roadmap.list(this.db, team.ring), listMembers(this.db, team)]);
		const names = new Map(members.map((m) => [m.userId, m.name]));
		return items
			.sort((a, b) => ["planned", "doing", "done"].indexOf(a.status) - ["planned", "doing", "done"].indexOf(b.status) || a.order - b.order)
			.map((i) => ({
				id: i.id,
				title: i.title,
				status: i.status,
				target: i.target,
				notes: i.notes,
				assignee: i.assignee ? (names.get(i.assignee) ?? "former member") : "",
				due: i.due ?? ""
			}));
	}

	async roadmapAdd(input: { title: string; target?: string; notes?: string; status?: string; assignee?: string; due?: string; team?: string }) {
		const team = await this.team(input.team);
		const members = await listMembers(this.db, team);
		const title = input.title.trim();
		if (!title) throw new Error("A milestone needs a title.");
		const item: Omit<RoadmapItem, "updatedAt"> = {
			id: globalThis.crypto.randomUUID(),
			title: title.slice(0, 140),
			target: (input.target ?? "").slice(0, 60),
			notes: (input.notes ?? "").slice(0, 4000),
			status: parseStatus(input.status) ?? "planned",
			order: Date.now(),
			assignee: this.assignee(input.assignee, members) ?? "",
			due: TeamTools.checkDue(input.due) ?? ""
		};
		await roadmap.save(this.db, team.ring, item, true);
		return { id: item.id, title: item.title };
	}

	async roadmapUpdate(input: { id: string; title?: string; target?: string; notes?: string; status?: string; assignee?: string; due?: string; team?: string }) {
		const team = await this.team(input.team);
		const items = await roadmap.list(this.db, team.ring);
		const item = items.find((i) => i.id === input.id || i.id.startsWith(input.id));
		if (!item) throw new Error(`No milestone with id ${input.id}. Use roadmap_list to see the ids.`);
		const members = await listMembers(this.db, team);
		const status = parseStatus(input.status);
		const next: Omit<RoadmapItem, "updatedAt"> = {
			id: item.id,
			title: input.title?.trim().slice(0, 140) || item.title,
			target: input.target !== undefined ? input.target.slice(0, 60) : item.target,
			notes: input.notes !== undefined ? input.notes.slice(0, 4000) : item.notes,
			status: status ?? item.status,
			order: status && status !== item.status ? Date.now() : item.order,
			assignee: this.assignee(input.assignee, members) ?? item.assignee ?? "",
			due: TeamTools.checkDue(input.due) ?? item.due ?? ""
		};
		await roadmap.save(this.db, team.ring, next, false);
		return { id: item.id, title: next.title, status: next.status };
	}

	async roadmapDelete(id: string, teamName?: string) {
		const team = await this.team(teamName);
		const item = (await roadmap.list(this.db, team.ring)).find((i) => i.id === id || i.id.startsWith(id));
		if (!item) throw new Error(`No milestone with id ${id}.`);
		await roadmap.remove(this.db, item.id);
		return { deleted: item.title };
	}

	async mindmapList(teamName?: string) {
		const team = await this.team(teamName);
		const nodes = await mindmap.list(this.db, team.ring);
		return nodes.map((n) => ({ id: n.id, text: n.text, parent: n.parent, color: n.color }));
	}

	private async node(team: TeamSummary, ref: string) {
		const nodes = await mindmap.list(this.db, team.ring);
		const r = ref.trim().toLowerCase();
		const found = nodes.find((n) => n.id === ref) ?? nodes.find((n) => n.id.startsWith(ref)) ?? nodes.find((n) => n.text.toLowerCase() === r);
		if (!found) throw new Error(`No mind map idea "${ref}". Use mindmap_list.`);
		return { found, nodes };
	}

	async mindmapAdd(input: { text: string; parent?: string; color?: string; team?: string }) {
		const team = await this.team(input.team);
		const parent = input.parent ? (await this.node(team, input.parent)).found : undefined;
		const nodes = await mindmap.list(this.db, team.ring);
		const siblings = nodes.filter((n) => n.parent === (parent?.id ?? null)).length;
		const id = globalThis.crypto.randomUUID();
		await mindmap.save(
			this.db,
			team.ring,
			{
				id,
				text: input.text.trim().slice(0, 200),
				parent: parent?.id ?? null,
				x: clamp(parent ? parent.x + NODE_W + 50 : 40, CANVAS_W - NODE_W),
				y: clamp(parent ? parent.y + siblings * (NODE_H + 12) : 40 + siblings * 120, CANVAS_H - NODE_H),
				color: input.color ?? parent?.color ?? "amber"
			},
			true
		);
		return { id, text: input.text };
	}

	/** Rename, recolor or move an idea under another parent ("" = make it a root). */
	async mindmapUpdate(input: { idea: string; text?: string; color?: string; parent?: string; team?: string }) {
		const team = await this.team(input.team);
		const { found } = await this.node(team, input.idea);
		let parent = found.parent;
		if (input.parent !== undefined) {
			if (input.parent.trim() === "") parent = null;
			else {
				const p = (await this.node(team, input.parent)).found;
				const nodes = await mindmap.list(this.db, team.ring);
				for (let cur: string | null = p.id; cur; cur = nodes.find((n) => n.id === cur)?.parent ?? null) {
					if (cur === found.id) throw new Error("An idea cannot move under itself.");
				}
				parent = p.id;
			}
		}
		const next = { ...found, text: input.text?.trim().slice(0, 200) || found.text, color: input.color ?? found.color, parent };
		await mindmap.save(this.db, team.ring, next, false);
		return { id: next.id, text: next.text, color: next.color, parent: next.parent };
	}

	/** Delete an idea; its children move up to its parent. */
	async mindmapDelete(idea: string, teamName?: string) {
		const team = await this.team(teamName);
		const { found, nodes } = await this.node(team, idea);
		for (const child of nodes.filter((n) => n.parent === found.id)) {
			await mindmap.save(this.db, team.ring, { ...child, parent: found.parent }, false);
		}
		await mindmap.remove(this.db, found.id);
		return { deleted: found.text };
	}

	/** Tidy the whole map: each tree left to right, trees stacked top to bottom. */
	async mindmapLayout(teamName?: string) {
		const team = await this.team(teamName);
		const nodes = await mindmap.list(this.db, team.ring);
		const kids = (id: string | null) => nodes.filter((n) => n.parent === id).sort((a, b) => a.y - b.y || a.x - b.x);
		const leaves = (n: MindNode): number => Math.max(1, kids(n.id).reduce((s, k) => s + leaves(k), 0));
		const roots = kids(null);
		const total = roots.reduce((s, r) => s + leaves(r), 0) + roots.length - 1;
		const row = Math.max(NODE_H + 4, Math.min(NODE_H + 24, Math.floor((CANVAS_H - 40) / Math.max(total, 1))));
		const pos = new Map<string, { x: number; y: number }>();
		let next = 20;
		const place = (n: MindNode, depth: number): number => {
			const ch = kids(n.id);
			let y: number;
			if (ch.length === 0) {
				y = next;
				next += row;
			} else {
				const ys = ch.map((c) => place(c, depth + 1));
				y = Math.round((ys[0]! + ys[ys.length - 1]!) / 2);
			}
			pos.set(n.id, { x: clamp(20 + depth * (NODE_W + 50), CANVAS_W - NODE_W), y: clamp(y, CANVAS_H - NODE_H) });
			return y;
		};
		for (const r of roots) {
			place(r, 0);
			next += row;
		}
		let moved = 0;
		for (const n of nodes) {
			const p = pos.get(n.id);
			if (p && (p.x !== n.x || p.y !== n.y)) {
				await mindmap.save(this.db, team.ring, { ...n, ...p }, false);
				moved++;
			}
		}
		return { ideas: nodes.length, moved, fits: next - row <= CANVAS_H };
	}

	async chatRead(limit = 30, teamName?: string) {
		const team = await this.team(teamName);
		const [messages, members] = await Promise.all([chat.list(this.db, team.ring, Math.min(Math.max(limit, 1), 200)), listMembers(this.db, team)]);
		const names = new Map(members.map((m) => [m.userId, m.name]));
		return messages.map((m) => ({ from: m.senderId === this.me.id ? "me" : (names.get(m.senderId ?? "") ?? "former member"), at: m.createdAt, text: m.text }));
	}

	async chatSend(text: string, teamName?: string) {
		const team = await this.team(teamName);
		const t = text.trim();
		if (!t) throw new Error("Empty message.");
		await chat.send(this.db, team.ring, t.slice(0, 2000));
		return { sent: true };
	}
}
