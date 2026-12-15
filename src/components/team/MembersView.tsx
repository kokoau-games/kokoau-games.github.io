import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
	deleteTeam,
	leaveTeam,
	listInvites,
	makeInvite,
	removeMember,
	renameTeam,
	revokeInvite,
	rotateKey,
	setMyName,
	type InviteInfo
} from "@/lib/team/api";

import type { ViewProps } from "./TeamView";
import { formatTime } from "./util";

const EXPIRY = [
	{ hours: 1, label: "1 hour" },
	{ hours: 24, label: "24 hours" },
	{ hours: 72, label: "3 days" },
	{ hours: 168, label: "7 days" }
];

export function MembersView({
	db,
	me,
	team,
	members,
	version,
	onError,
	onTeamsChanged,
	reloadMembers
}: ViewProps & { onTeamsChanged: () => void; reloadMembers: () => Promise<void> }) {
	const isHead = team.role === "head";
	const mine = members.find((m) => m.userId === me.id);
	const [name, setName] = useState("");
	const [teamName, setTeamName] = useState(team.name);
	const [invites, setInvites] = useState<InviteInfo[]>([]);
	const [hours, setHours] = useState(24);
	const [uses, setUses] = useState(1);
	const [link, setLink] = useState("");
	const [copied, setCopied] = useState(false);
	const [busy, setBusy] = useState(false);

	useEffect(() => setName(mine?.name ?? ""), [mine?.name]);

	const loadInvites = useCallback(async () => {
		if (isHead) setInvites(await listInvites(db, team.id));
	}, [db, team.id, isHead]);
	useEffect(() => {
		loadInvites().catch(onError);
	}, [loadInvites, version, onError]);

	async function run(action: () => Promise<void>) {
		setBusy(true);
		try {
			await action();
		} catch (e) {
			onError(e);
		} finally {
			setBusy(false);
		}
	}

	const saveName = (event: FormEvent) => {
		event.preventDefault();
		void run(async () => {
			await setMyName(db, me, team, name.trim());
			await reloadMembers();
		});
	};

	const saveTeamName = (event: FormEvent) => {
		event.preventDefault();
		void run(async () => {
			await renameTeam(db, team, teamName.trim());
			onTeamsChanged();
		});
	};

	const createLink = (event: FormEvent) => {
		event.preventDefault();
		void run(async () => {
			const token = await makeInvite(db, team, hours, uses);
			setLink(`${window.location.origin}/team#join=${token}`);
			setCopied(false);
			await loadInvites();
		});
	};

	const remove = (userId: string, label: string) => {
		if (!window.confirm(`Remove ${label} from the team? The team moves to a new encryption key they never get.`)) return;
		void run(async () => {
			await removeMember(db, team, members, userId);
			onTeamsChanged();
		});
	};

	return (
		<div className="team-members">
			<section className="team-panel">
				<h3>Members ({members.length})</h3>
				<ul className="team-list" role="list">
					{members.map((m) => (
						<li key={m.userId}>
							<span>
								<strong>{m.name}</strong>
								{m.userId === me.id && " (you)"}
								{m.role === "head" && <span className="team-chip">Head</span>}
							</span>
							<span className="team-muted">joined {formatTime(m.joinedAt)}</span>
							{isHead && m.role !== "head" && (
								<button type="button" className="team-button danger" disabled={busy} onClick={() => remove(m.userId, m.name)}>
									Remove
								</button>
							)}
						</li>
					))}
				</ul>
				<form className="team-row" onSubmit={saveName}>
					<input aria-label="Your name in this team" placeholder="Your name in this team" maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} />
					<button type="submit" className="team-button" disabled={busy}>
						Save my name
					</button>
				</form>
			</section>

			{isHead && (
				<section className="team-panel">
					<h3>Invite someone</h3>
					<p className="team-muted">
						Only people with the link can join. The secret part of the link never reaches the server. Send it privately and
						revoke it if it leaks.
					</p>
					<form className="team-row" onSubmit={createLink}>
						<label>
							Valid for{" "}
							<select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
								{EXPIRY.map((x) => (
									<option key={x.hours} value={x.hours}>
										{x.label}
									</option>
								))}
							</select>
						</label>
						<label>
							Uses{" "}
							<select value={uses} onChange={(e) => setUses(Number(e.target.value))}>
								{[1, 2, 5, 10].map((n) => (
									<option key={n} value={n}>
										{n}
									</option>
								))}
							</select>
						</label>
						<button type="submit" className="team-button primary" disabled={busy}>
							Create invite link
						</button>
					</form>
					{link && (
						<div className="team-row">
							<input readOnly aria-label="Invite link" value={link} onFocus={(e) => e.currentTarget.select()} />
							<button
								type="button"
								className="team-button"
								onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}
							>
								{copied ? "Copied" : "Copy"}
							</button>
						</div>
					)}
					{invites.length > 0 && (
						<ul className="team-list" role="list">
							{invites.map((i) => {
								const expired = new Date(i.expiresAt) <= new Date();
								const state = i.revoked ? "revoked" : expired ? "expired" : i.uses >= i.maxUses ? "used up" : "active";
								return (
									<li key={i.id}>
										<span>
											Invite <code>{i.id.slice(0, 8)}</code> · {i.uses}/{i.maxUses} used · until {formatTime(i.expiresAt)}
										</span>
										<span className="team-chip">{state}</span>
										{state === "active" && (
											<button type="button" className="team-button" disabled={busy} onClick={() => void run(async () => { await revokeInvite(db, i.id); await loadInvites(); })}>
												Revoke
											</button>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</section>
			)}

			{isHead ? (
				<section className="team-panel">
					<h3>Team settings</h3>
					<form className="team-row" onSubmit={saveTeamName}>
						<input aria-label="Team name" maxLength={80} required value={teamName} onChange={(e) => setTeamName(e.target.value)} />
						<button type="submit" className="team-button" disabled={busy}>
							Rename team
						</button>
					</form>
					<div className="team-row">
						<button
							type="button"
							className="team-button"
							disabled={busy}
							onClick={() => void run(async () => { await rotateKey(db, team, members); onTeamsChanged(); })}
						>
							Rotate encryption key
						</button>
						<span className="team-muted">Key version {team.ring.current}. Rotating also revokes all open invites.</span>
					</div>
					<div className="team-row">
						<button
							type="button"
							className="team-button danger"
							disabled={busy}
							onClick={() => {
								const typed = window.prompt(`This deletes the team with its roadmap, mind map and chat for everyone. Type the team name “${team.name}” to confirm.`);
								if (typed === team.name) void run(async () => { await deleteTeam(db, team.id); onTeamsChanged(); });
							}}
						>
							Delete team
						</button>
					</div>
				</section>
			) : (
				<section className="team-panel">
					<h3>Leave</h3>
					<button
						type="button"
						className="team-button danger"
						disabled={busy}
						onClick={() => {
							if (window.confirm("Leave this team? You need a new invite to come back.")) void run(async () => { await leaveTeam(db, me, team.id); onTeamsChanged(); });
						}}
					>
						Leave team
					</button>
				</section>
			)}
		</div>
	);
}
