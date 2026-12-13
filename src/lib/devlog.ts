// One list of devlog entries: posts written here (src/content/posts) plus the devlog posts
// each game has on itch.io, read from the game's itch.io devlog RSS feed at build time.
// The site is rebuilt every day (see .github/workflows/deploy.yml), so new itch.io devlogs show up on their own.
import { getCollection } from "astro:content";

import games from "../data/games.json";
import company from "../data/company.json";

export interface DevlogEntry {
	href: string;
	title: string;
	summary: string;
	date: Date;
	timeZone: string;
	author: string;
	postText?: string;
	/** Set for posts that live on itch.io: the game they belong to. */
	itchGame?: string;
}

const ITCH_TIME_ZONE = "Europe/Bratislava";

function decodeEntities(text: string): string {
	return text
		.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
		.replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&");
}

function tag(item: string, name: string): string {
	const match = item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
	if (!match?.[1]) return "";
	return match[1].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1").trim();
}

function toSummary(html: string): string {
	const text = decodeEntities(decodeEntities(html).replace(/<[^>]+>/g, " "))
		.replace(/\s+/g, " ")
		.trim();
	return text.length > 220 ? `${text.slice(0, 217).trimEnd()}…` : text;
}

async function fetchItchDevlog(gameName: string, feedURL: string): Promise<DevlogEntry[]> {
	try {
		const response = await fetch(feedURL, { headers: { "User-Agent": "Mozilla/5.0 (compatible; site-builder)" } });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const xml = await response.text();
		const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
		return items.flatMap((item) => {
			const link = tag(item, "link");
			const date = new Date(tag(item, "pubDate"));
			if (!link || Number.isNaN(date.getTime())) return [];
			return [
				{
					href: link,
					title: decodeEntities(tag(item, "title")),
					summary: toSummary(tag(item, "description")),
					date,
					timeZone: ITCH_TIME_ZONE,
					author: company.name,
					itchGame: gameName
				}
			];
		});
	} catch (error) {
		// A missing feed must never break the build: the site just shows the posts it has.
		console.warn(`[devlog] Could not read ${feedURL}: ${error}`);
		return [];
	}
}

let cached: Promise<DevlogEntry[]> | undefined;

/** All devlog entries, newest first. */
export function getDevlogEntries(): Promise<DevlogEntry[]> {
	cached ??= (async () => {
		const posts = await getCollection("posts", ({ data }) => (import.meta.env.PROD ? !data.draft : true));
		const local: DevlogEntry[] = posts.map((post) => ({
			href: `/blog/${post.id}`,
			title: post.data.title,
			summary: post.data.summary,
			date: post.data.pubDate,
			timeZone: post.data.timeZone,
			author: post.data.author,
			postText: post.body
		}));

		const itch = await Promise.all(
			games.filter((g) => g.itchURL).map((g) => fetchItchDevlog(g.name, `${g.itchURL}/devlog.rss`))
		);

		return [...local, ...itch.flat()].sort((a, b) => b.date.getTime() - a.date.getTime());
	})();
	return cached;
}
