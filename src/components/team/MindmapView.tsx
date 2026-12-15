import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { mindmap, type MindNode } from "@/lib/team/api";

import type { ViewProps } from "./TeamView";

const COLORS = ["amber", "coral", "teal", "violet", "slate"] as const;
const NODE_W = 180;
const NODE_H = 48;
const CANVAS_W = 2400;
const CANVAS_H = 1400;

function clamp(value: number, max: number): number {
	return Math.max(0, Math.min(max, Math.round(value)));
}

export function MindmapView({ db, team, version, onError }: ViewProps) {
	const [nodes, setNodes] = useState<MindNode[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	const [text, setText] = useState("");
	const drag = useRef<{ id: string; dx: number; dy: number; startX: number; startY: number; moved: boolean } | null>(null);

	const load = useCallback(() => mindmap.list(db, team.ring).then(setNodes).catch(onError), [db, team.ring, onError]);
	useEffect(() => {
		// Do not overwrite a node while it is being dragged.
		if (!drag.current) void load();
	}, [load, version]);

	const current = nodes.find((n) => n.id === selected) ?? null;
	useEffect(() => setText(current?.text ?? ""), [current?.id, current?.text]);

	async function save(node: MindNode, isNew: boolean) {
		try {
			await mindmap.save(db, team.ring, node, isNew);
		} catch (e) {
			onError(e);
			await load();
		}
	}

	async function add() {
		const parent = current;
		const siblings = nodes.filter((n) => n.parent === (parent?.id ?? null)).length;
		const node: MindNode = {
			id: globalThis.crypto.randomUUID(),
			text: parent ? "New idea" : "Main topic",
			parent: parent?.id ?? null,
			x: clamp(parent ? parent.x + NODE_W + 60 : 80 + siblings * 40, CANVAS_W - NODE_W),
			y: clamp(parent ? parent.y + (siblings - 1) * (NODE_H + 24) : 80 + siblings * 120, CANVAS_H - NODE_H),
			color: parent?.color ?? "amber"
		};
		setNodes((list) => [...list, node]);
		setSelected(node.id);
		await save(node, true);
	}

	async function update(patch: Partial<MindNode>) {
		if (!current) return;
		const node = { ...current, ...patch };
		setNodes((list) => list.map((n) => (n.id === node.id ? node : n)));
		await save(node, false);
	}

	async function remove() {
		if (!current) return;
		const doomed = new Set([current.id]);
		let grew = true;
		while (grew) {
			grew = false;
			for (const n of nodes) {
				if (n.parent && doomed.has(n.parent) && !doomed.has(n.id)) {
					doomed.add(n.id);
					grew = true;
				}
			}
		}
		if (!window.confirm(doomed.size > 1 ? `Delete this idea and ${doomed.size - 1} below it?` : "Delete this idea?")) return;
		try {
			for (const id of doomed) await mindmap.remove(db, id);
		} catch (e) {
			onError(e);
		}
		setSelected(null);
		await load();
	}

	function onPointerDown(event: ReactPointerEvent<HTMLDivElement>, node: MindNode) {
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = { id: node.id, dx: event.clientX - node.x, dy: event.clientY - node.y, startX: node.x, startY: node.y, moved: false };
		setSelected(node.id);
	}

	function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
		const d = drag.current;
		if (!d) return;
		const x = clamp(event.clientX - d.dx, CANVAS_W - NODE_W);
		const y = clamp(event.clientY - d.dy, CANVAS_H - NODE_H);
		if (Math.abs(x - d.startX) + Math.abs(y - d.startY) > 3) d.moved = true;
		setNodes((list) => list.map((n) => (n.id === d.id ? { ...n, x, y } : n)));
	}

	function onPointerUp() {
		const d = drag.current;
		drag.current = null;
		if (!d?.moved) return;
		const node = nodes.find((n) => n.id === d.id);
		if (node) void save(node, false);
	}

	const byId = new Map(nodes.map((n) => [n.id, n]));

	return (
		<div>
			<div className="team-row team-toolbar">
				<button type="button" className="team-button primary" onClick={() => void add()}>
					{current ? "+ Add idea under selected" : "+ Add topic"}
				</button>
				{current && (
					<>
						<input
							aria-label="Idea text"
							maxLength={200}
							value={text}
							onChange={(e) => setText(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter") void update({ text: text.trim() || current.text });
							}}
						/>
						<button type="button" className="team-button" onClick={() => void update({ text: text.trim() || current.text })}>
							Save text
						</button>
						<span className="team-swatches">
							{COLORS.map((c) => (
								<button
									key={c}
									type="button"
									aria-label={`Color ${c}`}
									className={`team-swatch mm-${c}${current.color === c ? " active" : ""}`}
									onClick={() => void update({ color: c })}
								/>
							))}
						</span>
						<button type="button" className="team-button danger" onClick={() => void remove()}>
							Delete
						</button>
						<button type="button" className="team-link" onClick={() => setSelected(null)}>
							Deselect
						</button>
					</>
				)}
			</div>
			<p className="team-muted">Drag ideas to move them. Select an idea to add ideas under it, rename, recolor or delete it.</p>

			<div className="team-mindmap" onPointerDown={(e) => e.target === e.currentTarget && setSelected(null)}>
				<div className="team-mindmap-canvas" style={{ width: CANVAS_W, height: CANVAS_H }}>
					<svg width={CANVAS_W} height={CANVAS_H} aria-hidden="true">
						{nodes.map((n) => {
							const p = n.parent ? byId.get(n.parent) : undefined;
							if (!p) return null;
							const x1 = p.x + NODE_W;
							const y1 = p.y + NODE_H / 2;
							const x2 = n.x;
							const y2 = n.y + NODE_H / 2;
							const mid = (x1 + x2) / 2;
							return <path key={n.id} d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`} />;
						})}
					</svg>
					{nodes.map((n) => (
						<div
							key={n.id}
							className={`team-node mm-${COLORS.includes(n.color as (typeof COLORS)[number]) ? n.color : "amber"}${n.id === selected ? " selected" : ""}${n.parent ? "" : " root"}`}
							style={{ left: n.x, top: n.y, width: NODE_W, minHeight: NODE_H }}
							onPointerDown={(e) => onPointerDown(e, n)}
							onPointerMove={onPointerMove}
							onPointerUp={onPointerUp}
						>
							{n.text}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
