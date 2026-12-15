import { useCallback, useEffect, useState, type FormEvent } from "react";

import { roadmap, type RoadmapItem, type RoadmapStatus } from "@/lib/team/api";

import type { ViewProps } from "./TeamView";

const COLUMNS: { id: RoadmapStatus; label: string }[] = [
	{ id: "planned", label: "Planned" },
	{ id: "doing", label: "In progress" },
	{ id: "done", label: "Done" }
];

type Draft = Omit<RoadmapItem, "updatedAt">;

function emptyDraft(status: RoadmapStatus = "planned"): Draft {
	return { id: "", title: "", notes: "", target: "", status, order: Date.now() };
}

export function RoadmapView({ db, me, team, members, version, onError }: ViewProps) {
	const names = new Map(members.map((m) => [m.userId, m.name]));
	const today = new Date().toISOString().slice(0, 10);
	const [items, setItems] = useState<RoadmapItem[]>([]);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [bulk, setBulk] = useState<string | null>(null);
	const [bulkMine, setBulkMine] = useState(true);
	const [bulkBusy, setBulkBusy] = useState(false);

	const load = useCallback(() => roadmap.list(db, team.ring).then(setItems).catch(onError), [db, team.ring, onError]);
	useEffect(() => {
		void load();
	}, [load, version]);

	async function save(item: Draft, isNew: boolean) {
		try {
			await roadmap.save(db, team.ring, item, isNew);
			await load();
		} catch (e) {
			onError(e);
		}
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!draft) return;
		const isNew = !draft.id;
		await save({ ...draft, id: draft.id || globalThis.crypto.randomUUID(), title: draft.title.trim() }, isNew);
		setDraft(null);
	}

	// One milestone per line: "Title | Target | Notes" (target and notes optional).
	async function addBulk(event: FormEvent) {
		event.preventDefault();
		if (bulk === null) return;
		const lines = bulk.split("\n").map((l) => l.trim()).filter(Boolean);
		setBulkBusy(true);
		try {
			let order = Date.now();
			for (const line of lines) {
				const [title = "", target = "", ...rest] = line.split("|").map((p) => p.trim());
				if (!title) continue;
				const item: Draft = {
					id: globalThis.crypto.randomUUID(),
					title: title.slice(0, 140),
					target: target.slice(0, 60),
					notes: rest.join(" | ").slice(0, 4000),
					status: "planned",
					order: order++,
					assignee: bulkMine ? me.id : "",
					due: ""
				};
				await roadmap.save(db, team.ring, item, true);
			}
			setBulk(null);
			await load();
		} catch (e) {
			onError(e);
			await load();
		} finally {
			setBulkBusy(false);
		}
	}

	function move(item: RoadmapItem, step: number) {
		const index = COLUMNS.findIndex((c) => c.id === item.status) + step;
		const column = COLUMNS[index];
		if (column) void save({ ...item, status: column.id, order: Date.now() }, false);
	}

	async function remove(item: RoadmapItem) {
		if (!window.confirm(`Delete “${item.title}”?`)) return;
		try {
			await roadmap.remove(db, item.id);
			await load();
		} catch (e) {
			onError(e);
		}
	}

	return (
		<div>
			<div className="team-row">
				<button type="button" className="team-button primary" onClick={() => setDraft(emptyDraft())}>
					+ Add milestone
				</button>
				<button type="button" className="team-button" onClick={() => setBulk(bulk === null ? "" : null)}>
					Bulk add
				</button>
			</div>

			{bulk !== null && (
				<form className="team-panel team-editor" onSubmit={addBulk}>
					<label>
						One milestone per line: Title | Target | Notes
						<textarea
							rows={10}
							maxLength={20000}
							placeholder={"Release on Steam | 2027\nFix shotgun trigger guard | Godot | floats in side view"}
							value={bulk}
							onChange={(e) => setBulk(e.target.value)}
						/>
					</label>
					<label className="team-check">
						<input type="checkbox" checked={bulkMine} onChange={(e) => setBulkMine(e.target.checked)} /> Assign all to me
					</label>
					<div className="team-row">
						<button type="submit" className="team-button primary" disabled={bulkBusy || !bulk.trim()}>
							{bulkBusy ? "Adding…" : `Add ${bulk.split("\n").filter((l) => l.trim()).length} milestones`}
						</button>
						<button type="button" className="team-link" onClick={() => setBulk(null)}>
							Cancel
						</button>
					</div>
				</form>
			)}

			{draft && (
				<form className="team-panel team-editor" onSubmit={submit}>
					<label>
						Title
						<input required maxLength={140} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
					</label>
					<label>
						Target (e.g. “March 2027” or “v1.2”)
						<input maxLength={60} value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value })} />
					</label>
					<label>
						Notes
						<textarea rows={4} maxLength={4000} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
					</label>
					<div className="team-row">
						<label>
							Who does it
							<select value={draft.assignee ?? ""} onChange={(e) => setDraft({ ...draft, assignee: e.target.value })}>
								<option value="">Nobody yet</option>
								{members.map((m) => (
									<option key={m.userId} value={m.userId}>
										{m.name}
									</option>
								))}
							</select>
						</label>
						<label>
							Due date
							<input type="date" value={draft.due ?? ""} onChange={(e) => setDraft({ ...draft, due: e.target.value })} />
						</label>
					</div>
					<label>
						Column
						<select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as RoadmapStatus })}>
							{COLUMNS.map((c) => (
								<option key={c.id} value={c.id}>
									{c.label}
								</option>
							))}
						</select>
					</label>
					<div className="team-row">
						<button type="submit" className="team-button primary">
							Save
						</button>
						<button type="button" className="team-link" onClick={() => setDraft(null)}>
							Cancel
						</button>
					</div>
				</form>
			)}

			<div className="team-board">
				{COLUMNS.map((column, columnIndex) => (
					<section key={column.id} className="team-column">
						<h3>
							{column.label} <span className="team-muted">({items.filter((i) => i.status === column.id).length})</span>
						</h3>
						{items
							.filter((i) => i.status === column.id)
							.sort((a, b) => a.order - b.order)
							.map((item) => (
								<article key={item.id} className="team-card">
									<header>
										<strong>{item.title}</strong>
										{item.target && <span className="team-chip">{item.target}</span>}
									</header>
									{(item.assignee || item.due) && (
										<p className="team-card-meta">
											{item.assignee && <span>👤 {names.get(item.assignee) ?? "Former member"}</span>}
											{item.due && (
												<span className={item.status !== "done" && item.due < today ? "team-overdue" : undefined}>
													📅 {new Date(`${item.due}T12:00:00`).toLocaleDateString()}
												</span>
											)}
										</p>
									)}
									{item.notes && <p className="team-notes">{item.notes}</p>}
									<div className="team-card-actions">
										<button type="button" disabled={columnIndex === 0} onClick={() => move(item, -1)} aria-label="Move left">
											←
										</button>
										<button type="button" disabled={columnIndex === COLUMNS.length - 1} onClick={() => move(item, 1)} aria-label="Move right">
											→
										</button>
										<button type="button" onClick={() => setDraft(item)}>
											Edit
										</button>
										<button type="button" onClick={() => void remove(item)}>
											Delete
										</button>
									</div>
								</article>
							))}
					</section>
				))}
			</div>
		</div>
	);
}
