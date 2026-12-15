import type { SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useState } from "react";

import { countUnread, listMembers, type Me, type Member, type TeamSummary } from "@/lib/team/api";

import { ChatView } from "./ChatView";
import { FilesView } from "./FilesView";
import { MembersView } from "./MembersView";
import { MindmapView } from "./MindmapView";
import { RoadmapView } from "./RoadmapView";

type Tab = "roadmap" | "mindmap" | "chat" | "files" | "members";
const TABS: { id: Tab; label: string }[] = [
	{ id: "roadmap", label: "Roadmap" },
	{ id: "mindmap", label: "Mind map" },
	{ id: "chat", label: "Chat" },
	{ id: "files", label: "Files" },
	{ id: "members", label: "Members" }
];

export interface ViewProps {
	db: SupabaseClient;
	me: Me;
	team: TeamSummary;
	members: Member[];
	/** Bumped whenever Realtime reports a change to this view's table. */
	version: number;
	onError: (error: unknown) => void;
}

export function TeamView({
	db,
	me,
	team,
	onError,
	onTeamsChanged
}: {
	db: SupabaseClient;
	me: Me;
	team: TeamSummary;
	onError: (error: unknown) => void;
	onTeamsChanged: () => void;
}) {
	const [tab, setTab] = useState<Tab>("roadmap");
	const [members, setMembers] = useState<Member[]>([]);
	const [versions, setVersions] = useState({ roadmap: 0, mindmap: 0, chat: 0, files: 0, members: 0 });
	const [unread, setUnread] = useState(0);

	const loadMembers = useCallback(() => listMembers(db, team).then(setMembers).catch(onError), [db, team, onError]);

	useEffect(() => {
		void loadMembers();
	}, [loadMembers, versions.members]);

	// Live updates. Realtime applies the same row level security as normal reads.
	useEffect(() => {
		const bump = (key: keyof typeof versions) => () => setVersions((v) => ({ ...v, [key]: v[key] + 1 }));
		const filter = `team_id=eq.${team.id}`;
		const channel = db
			.channel(`team-${team.id}`)
			.on("postgres_changes", { event: "*", schema: "public", table: "roadmap_items", filter }, bump("roadmap"))
			.on("postgres_changes", { event: "*", schema: "public", table: "mindmap_nodes", filter }, bump("mindmap"))
			.on("postgres_changes", { event: "*", schema: "public", table: "messages", filter }, bump("chat"))
			.on("postgres_changes", { event: "*", schema: "public", table: "team_files", filter }, bump("files"))
			.on("postgres_changes", { event: "*", schema: "public", table: "team_members", filter }, () => {
				bump("members")();
				// A member was removed or added: the team key may have changed, so reload it.
				onTeamsChanged();
			})
			.subscribe();
		return () => {
			void db.removeChannel(channel);
		};
	}, [db, team.id, onTeamsChanged]);

	// Unread chat messages: remember per team (on this device) when the chat was last open.
	useEffect(() => {
		const key = `kokoau-seen-${team.id}`;
		if (tab === "chat") {
			localStorage.setItem(key, new Date().toISOString());
			setUnread(0);
			return;
		}
		const since = localStorage.getItem(key);
		if (!since) {
			localStorage.setItem(key, new Date().toISOString());
			return;
		}
		countUnread(db, me, team.id, since).then(setUnread).catch(() => {});
	}, [db, me, team.id, tab, versions.chat]);

	useEffect(() => {
		const base = document.title.replace(/^\(\d+\) /, "");
		document.title = unread > 0 ? `(${unread}) ${base}` : base;
	}, [unread]);

	const props = { db, me, team, members, onError };

	return (
		<div className="team-view">
			<div className="team-tabs" role="tablist">
				{TABS.map((t) => (
					<button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
						{t.label}
						{t.id === "chat" && unread > 0 && (
							<span className="team-badge" aria-label={`${unread} unread`}>
								{unread > 99 ? "99+" : unread}
							</span>
						)}
					</button>
				))}
			</div>
			<div role="tabpanel">
				{tab === "roadmap" && <RoadmapView {...props} version={versions.roadmap} />}
				{tab === "mindmap" && <MindmapView {...props} version={versions.mindmap} />}
				{tab === "chat" && <ChatView {...props} version={versions.chat} />}
				{tab === "files" && <FilesView {...props} version={versions.files} />}
				{tab === "members" && <MembersView {...props} version={versions.members} onTeamsChanged={onTeamsChanged} reloadMembers={loadMembers} />}
			</div>
		</div>
	);
}
