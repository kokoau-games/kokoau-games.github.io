import type { SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";

import { newsletterExport, siteStats, type DayViews, type Subscriber } from "@/lib/team/api";

/** Visit counts and newsletter sign-ups. Only team creators get data; the database checks it. */
export function OwnerPanel({ db, onError }: { db: SupabaseClient; onError: (e: unknown) => void }) {
	const [open, setOpen] = useState(false);
	const [days, setDays] = useState(30);
	const [views, setViews] = useState<DayViews[] | null>(null);
	const [subs, setSubs] = useState<Subscriber[] | null>(null);

	useEffect(() => {
		if (!open) return;
		siteStats(db, days).then(setViews).catch(onError);
		newsletterExport(db).then(setSubs).catch(onError);
	}, [open, days, db, onError]);

	const total = views?.reduce((sum, v) => sum + v.views, 0) ?? 0;
	const byPage = new Map<string, number>();
	const byDay = new Map<string, number>();
	for (const v of views ?? []) {
		byPage.set(v.path, (byPage.get(v.path) ?? 0) + v.views);
		byDay.set(v.day, (byDay.get(v.day) ?? 0) + v.views);
	}
	const pages = [...byPage].sort((a, b) => b[1] - a[1]).slice(0, 15);
	const dayList = [...byDay].sort((a, b) => a[0].localeCompare(b[0]));
	const peak = Math.max(1, ...dayList.map((d) => d[1]));

	function exportCsv() {
		if (!subs) return;
		const unsub = (t: string) => `${window.location.origin}/unsubscribe?t=${t}`;
		const rows = [["email", "language", "signed_up", "unsubscribe_link"], ...subs.map((s) => [s.email, s.lang, s.created_at, unsub(s.token)])];
		const csv = rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(",")).join("\n");
		const a = document.createElement("a");
		a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
		a.download = "kokoau-newsletter.csv";
		a.click();
	}

	return (
		<details className="team-panel team-owner" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
			<summary>
				<strong>Site owner</strong> <span className="team-muted">visits and newsletter (only you see this)</span>
			</summary>
			{views && (
				<section>
					<div className="team-row">
						<h3>
							{total} page views in the last {days} days
						</h3>
						<select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
							<option value={7}>7 days</option>
							<option value={30}>30 days</option>
							<option value={90}>90 days</option>
							<option value={365}>1 year</option>
						</select>
					</div>
					<div className="team-spark" aria-hidden="true">
						{dayList.map(([day, n]) => (
							<span key={day} title={`${day}: ${n}`} style={{ height: `${Math.max(4, (n / peak) * 100)}%` }} />
						))}
					</div>
					<table className="team-table">
						<thead>
							<tr>
								<th>Page</th>
								<th>Views</th>
							</tr>
						</thead>
						<tbody>
							{pages.map(([path, n]) => (
								<tr key={path}>
									<td>{path}</td>
									<td>{n}</td>
								</tr>
							))}
						</tbody>
					</table>
					<p className="team-muted">Counted without cookies or IP addresses: one counter per page per day.</p>
				</section>
			)}
			{subs && (
				<section>
					<div className="team-row">
						<h3>{subs.length} newsletter subscribers</h3>
						<button type="button" className="team-button" onClick={exportCsv} disabled={subs.length === 0}>
							Download CSV
						</button>
					</div>
					<p className="team-muted">
						The CSV has a personal unsubscribe link for each address. Put it at the bottom of every email you send.
					</p>
				</section>
			)}
		</details>
	);
}
