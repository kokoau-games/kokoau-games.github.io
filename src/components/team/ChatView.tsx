import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { chat, type ChatMessage } from "@/lib/team/api";

import type { ViewProps } from "./TeamView";
import { formatTime } from "./util";

export function ChatView({ db, me, team, members, version, onError }: ViewProps) {
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [draft, setDraft] = useState("");
	const [sending, setSending] = useState(false);
	const log = useRef<HTMLDivElement>(null);

	const load = useCallback(() => chat.list(db, team.ring).then(setMessages).catch(onError), [db, team.ring, onError]);
	useEffect(() => {
		void load();
	}, [load, version]);
	// Scroll only the message list. scrollIntoView would also scroll the whole page down past the tabs.
	useEffect(() => {
		const el = log.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [messages.length]);

	const names = new Map(members.map((m) => [m.userId, m.name]));
	const isHead = team.role === "head";

	async function send(event?: FormEvent) {
		event?.preventDefault();
		const text = draft.trim();
		if (!text || sending) return;
		setSending(true);
		try {
			await chat.send(db, team.ring, text);
			setDraft("");
			await load();
		} catch (e) {
			onError(e);
		} finally {
			setSending(false);
		}
	}

	async function remove(id: string) {
		if (!window.confirm("Delete this message for everyone?")) return;
		try {
			await chat.remove(db, id);
			await load();
		} catch (e) {
			onError(e);
		}
	}

	return (
		<div className="team-chat">
			<div className="team-chat-log" aria-live="polite" ref={log}>
				{messages.length === 0 && <p className="team-muted">No messages yet. Say hi.</p>}
				{messages.map((m) => {
					const mine = m.senderId === me.id;
					return (
						<div key={m.id} className={`team-message${mine ? " mine" : ""}`}>
							<div className="team-message-meta">
								<strong>{mine ? "You" : (names.get(m.senderId ?? "") ?? "Former member")}</strong>
								<span className="team-muted">{formatTime(m.createdAt)}</span>
								{(mine || isHead) && (
									<button type="button" className="team-link" onClick={() => void remove(m.id)} aria-label="Delete message">
										×
									</button>
								)}
							</div>
							<div className="team-message-text">{m.text}</div>
						</div>
					);
				})}
			</div>
			<form className="team-chat-input" onSubmit={send}>
				<textarea
					aria-label="Message"
					rows={2}
					maxLength={2000}
					placeholder="Write a message. Enter sends, Shift+Enter adds a line."
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							void send();
						}
					}}
				/>
				<button type="submit" className="team-button primary" disabled={sending || !draft.trim()}>
					Send
				</button>
			</form>
		</div>
	);
}
