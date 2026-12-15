import { useCallback, useEffect, useRef, useState } from "react";

import { FILE_LIMIT, files, type TeamFile } from "@/lib/team/api";

import type { ViewProps } from "./TeamView";
import { formatTime } from "./util";

function size(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function FilesView({ db, me, team, members, version, onError }: ViewProps) {
	const [list, setList] = useState<TeamFile[]>([]);
	const [busy, setBusy] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const names = new Map(members.map((m) => [m.userId, m.name]));
	const isHead = team.role === "head";

	const load = useCallback(() => files.list(db, team.ring).then(setList).catch(onError), [db, team.ring, onError]);
	useEffect(() => {
		void load();
	}, [load, version]);

	async function upload(chosen: FileList | null) {
		if (!chosen?.length) return;
		try {
			for (const file of Array.from(chosen)) {
				setBusy(`Encrypting and uploading ${file.name}…`);
				await files.upload(db, team.ring, file);
			}
			await load();
		} catch (e) {
			onError(e);
		} finally {
			setBusy("");
			if (input.current) input.current.value = "";
		}
	}

	async function download(file: TeamFile) {
		try {
			setBusy(`Downloading and decrypting ${file.name}…`);
			const blob = await files.download(db, team.ring, file);
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = file.name;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 10_000);
		} catch (e) {
			onError(e);
		} finally {
			setBusy("");
		}
	}

	async function remove(file: TeamFile) {
		if (!window.confirm(`Delete “${file.name}” for everyone?`)) return;
		try {
			await files.remove(db, team.id, file.id);
			await load();
		} catch (e) {
			onError(e);
		}
	}

	return (
		<div>
			<div className="team-row">
				<label className="team-button primary team-upload">
					+ Upload files
					<input ref={input} type="file" multiple onChange={(e) => void upload(e.target.files)} disabled={Boolean(busy)} />
				</label>
				<span className="team-muted">Up to {Math.floor(FILE_LIMIT / 1024 / 1024)} MB each. Files are encrypted in your browser before upload.</span>
			</div>
			{busy && <p className="team-notice">{busy}</p>}
			{list.length === 0 ? (
				<p className="team-muted">No files yet.</p>
			) : (
				<ul className="team-files" role="list">
					{list.map((f) => (
						<li key={f.id}>
							<button type="button" className="team-link" onClick={() => void download(f)}>
								{f.name}
							</button>
							<span className="team-muted">
								{size(f.size)} · {f.createdBy === me.id ? "you" : (names.get(f.createdBy ?? "") ?? "former member")} · {formatTime(f.createdAt)}
							</span>
							{(f.createdBy === me.id || isHead) && (
								<button type="button" className="team-link" onClick={() => void remove(f)} aria-label={`Delete ${f.name}`}>
									Delete
								</button>
							)}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
