import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { acceptInvite, canCreateTeams, createTeam, listTeams, loadOrCreateMe, type Me, type TeamSummary } from "@/lib/team/api";
import { supabase } from "@/lib/team/client";
import { derivePasswordKeys } from "@/lib/team/crypto";

import { OwnerPanel } from "./OwnerPanel";
import { TeamView } from "./TeamView";
import { message } from "./util";
import "./team.css";

const PENDING_INVITE = "kokoau-pending-invite";

/** An invite link looks like /team#join=<token>. Move the token out of the address bar at once. */
function takeInviteFromUrl(): void {
	const match = /^#join=(.+)$/.exec(window.location.hash);
	if (!match?.[1]) return;
	sessionStorage.setItem(PENDING_INVITE, decodeURIComponent(match[1]));
	history.replaceState(null, "", window.location.pathname);
}

export default function TeamApp() {
	if (!supabase) {
		return (
			<div className="team-panel">
				<h2>Team area is not connected yet</h2>
				<p>The backend address has not been set for this build.</p>
			</div>
		);
	}
	return <App db={supabase} />;
}

function App({ db }: { db: SupabaseClient }) {
	const [session, setSession] = useState<Session | null | undefined>(undefined);
	const [me, setMe] = useState<Me | null>(null);

	useEffect(() => {
		takeInviteFromUrl();
		void db.auth.getSession().then(({ data }) => setSession(data.session));
		const { data } = db.auth.onAuthStateChange((_event, next) => {
			setSession(next);
			if (!next) setMe(null);
		});
		return () => data.subscription.unsubscribe();
	}, [db]);

	if (session === undefined) return <p className="team-muted">Loading…</p>;
	if (!session || !me) return <KeyForm db={db} session={session} onReady={setMe} />;
	return <Workspace db={db} me={me} email={session.user.email ?? ""} />;
}

// --------------------------------------------------------------------------------------------------
// Sign up, sign in, unlock
// --------------------------------------------------------------------------------------------------

function KeyForm({ db, session, onReady }: { db: SupabaseClient; session: Session | null; onReady: (me: Me) => void }) {
	const locked = Boolean(session);
	const [mode, setMode] = useState<"signin" | "signup">("signin");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [confirm, setConfirm] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const hasInvite = typeof sessionStorage !== "undefined" && Boolean(sessionStorage.getItem(PENDING_INVITE));

	async function submit(event: FormEvent) {
		event.preventDefault();
		setError("");
		setNotice("");
		const address = (session?.user.email ?? email).trim().toLowerCase();
		if (mode === "signup" && !locked) {
			if (password.length < 12) return setError("Use at least 12 characters.");
			if (password !== confirm) return setError("The passwords do not match.");
		}
		setBusy(true);
		try {
			const keys = await derivePasswordKeys(address, password);
			let userId: string;
			if (mode === "signup" && !locked) {
				const { data, error: e } = await db.auth.signUp({
					email: address,
					password: keys.authPassword,
					options: { emailRedirectTo: `${window.location.origin}/team` }
				});
				if (e) throw e;
				if (!data.session || !data.user) {
					setNotice("Account created. Confirm it with the link we emailed you, then sign in here.");
					setMode("signin");
					setPassword("");
					setConfirm("");
					return;
				}
				userId = data.user.id;
			} else {
				// Signing in again also proves the password is right before it unlocks anything.
				const { data, error: e } = await db.auth.signInWithPassword({ email: address, password: keys.authPassword });
				if (e) throw new Error(e.message === "Invalid login credentials" ? "Wrong email or password." : e.message);
				userId = data.user.id;
			}
			onReady(await loadOrCreateMe(db, userId, keys.vaultKey));
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<form className="team-panel team-auth" onSubmit={submit}>
			<h2>{locked ? "Unlock your team space" : mode === "signin" ? "Sign in" : "Create an account"}</h2>
			{hasInvite && <p className="team-notice">You opened an invite link. Sign in or create an account to join the team.</p>}
			{locked ? (
				<p className="team-muted">
					Signed in as <strong>{session?.user.email}</strong>. Your password unlocks the encryption keys on this device.
				</p>
			) : (
				<label>
					Email
					<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
				</label>
			)}
			<label>
				Password
				<input
					type="password"
					autoComplete={mode === "signup" ? "new-password" : "current-password"}
					required
					minLength={mode === "signup" && !locked ? 12 : 1}
					value={password}
					onChange={(e) => setPassword(e.target.value)}
				/>
			</label>
			{mode === "signup" && !locked && (
				<>
					<label>
						Password again
						<input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
					</label>
					<p className="team-warning">
						Your password is also the key to your encrypted data. There is no reset: if you forget it, nobody (not even the
						server) can open your data, and the head of your team has to invite a new account.
					</p>
				</>
			)}
			{error && <p className="team-error" role="alert">{error}</p>}
			{notice && <p className="team-notice">{notice}</p>}
			<div className="team-row">
				<button type="submit" className="team-button primary" disabled={busy}>
					{busy ? "Working…" : locked ? "Unlock" : mode === "signin" ? "Sign in" : "Create account"}
				</button>
				{locked ? (
					<button type="button" className="team-link" onClick={() => void db.auth.signOut()}>
						Sign out
					</button>
				) : (
					<button type="button" className="team-link" onClick={() => setMode(mode === "signin" ? "signup" : "signin")}>
						{mode === "signin" ? "No account yet? Create one" : "Have an account? Sign in"}
					</button>
				)}
			</div>
		</form>
	);
}

// --------------------------------------------------------------------------------------------------
// Signed in and unlocked
// --------------------------------------------------------------------------------------------------

function Workspace({ db, me, email }: { db: SupabaseClient; me: Me; email: string }) {
	const [teams, setTeams] = useState<TeamSummary[] | null>(null);
	const [activeId, setActiveId] = useState<string | null>(null);
	const [creator, setCreator] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [newName, setNewName] = useState("");
	const [inviteLink, setInviteLink] = useState("");

	const refresh = useCallback(async () => {
		const list = await listTeams(db, me);
		setTeams(list);
		setActiveId((current) => (current && list.some((t) => t.id === current) ? current : (list[0]?.id ?? null)));
	}, [db, me]);

	const join = useCallback(
		async (token: string) => {
			const teamId = await acceptInvite(db, me, token);
			await refresh();
			setActiveId(teamId);
			setNotice("You joined the team.");
		},
		[db, me, refresh]
	);

	useEffect(() => {
		void (async () => {
			try {
				setCreator(await canCreateTeams(db, me));
				const pending = sessionStorage.getItem(PENDING_INVITE);
				if (pending) {
					sessionStorage.removeItem(PENDING_INVITE);
					await join(pending).catch((e: unknown) => setError(`Invite: ${message(e)}`));
				}
				await refresh();
			} catch (e) {
				setError(message(e));
			}
		})();
	}, [db, me, join, refresh]);

	async function create(event: FormEvent) {
		event.preventDefault();
		setError("");
		try {
			const id = await createTeam(db, me, newName.trim());
			setNewName("");
			await refresh();
			setActiveId(id);
		} catch (e) {
			setError(message(e));
		}
	}

	async function joinFromLink(event: FormEvent) {
		event.preventDefault();
		setError("");
		const token = inviteLink.trim().replace(/^.*#join=/, "");
		try {
			await join(decodeURIComponent(token));
			setInviteLink("");
		} catch (e) {
			setError(`Invite: ${message(e)}`);
		}
	}

	// Stable callbacks: the views reload their data when these change, so new ones on every render would loop.
	const showError = useCallback((e: unknown) => setError(message(e)), []);
	const teamsChanged = useCallback(() => {
		refresh().catch((e: unknown) => setError(message(e)));
	}, [refresh]);

	const active = teams?.find((t) => t.id === activeId) ?? null;

	return (
		<div className="team-workspace">
			<div className="team-topbar">
				{teams && teams.length > 1 ? (
					<select aria-label="Team" value={activeId ?? ""} onChange={(e) => setActiveId(e.target.value)}>
						{teams.map((t) => (
							<option key={t.id} value={t.id}>
								{t.name}
							</option>
						))}
					</select>
				) : (
					<strong className="team-title">{active?.name ?? "Team"}</strong>
				)}
				<span className="team-muted team-whoami">
					{email} · <span title="Content is encrypted in your browser before it is sent">🔒 end-to-end encrypted</span>
				</span>
				<button type="button" className="team-link" onClick={() => void db.auth.signOut()}>
					Sign out
				</button>
			</div>

			{error && (
				<p className="team-error" role="alert">
					{error} <button type="button" className="team-link" onClick={() => setError("")}>Dismiss</button>
				</p>
			)}
			{notice && (
				<p className="team-notice">
					{notice} <button type="button" className="team-link" onClick={() => setNotice("")}>OK</button>
				</p>
			)}

			{teams === null && <p className="team-muted">Decrypting your teams…</p>}

			{active && (
				<TeamView
					key={`${active.id}:${active.ring.current}`}
					db={db}
					me={me}
					team={active}
					onError={showError}
					onTeamsChanged={teamsChanged}
				/>
			)}

			{teams && (teams.length === 0 || creator) && (
				<div className="team-panel-row">
					{teams.length === 0 && (
						<form className="team-panel" onSubmit={joinFromLink}>
							<h3>Join a team</h3>
							<p className="team-muted">You are not in a team yet. Paste the invite link the head of the team sent you.</p>
							<input
								aria-label="Invite link"
								placeholder="https://…/team#join=…"
								value={inviteLink}
								onChange={(e) => setInviteLink(e.target.value)}
								required
							/>
							<button type="submit" className="team-button primary">
								Join
							</button>
						</form>
					)}
					{creator && (
						<form className="team-panel" onSubmit={create}>
							<h3>Create a team</h3>
							<p className="team-muted">You become its head and can invite others with private links.</p>
							<input aria-label="Team name" placeholder="Team name" maxLength={80} required value={newName} onChange={(e) => setNewName(e.target.value)} />
							<button type="submit" className="team-button primary">
								Create team
							</button>
						</form>
					)}
				</div>
			)}

			{creator && <OwnerPanel db={db} onError={showError} />}
		</div>
	);
}
