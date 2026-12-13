import rss from "@astrojs/rss";
import { getDevlogEntries } from "../lib/devlog";
import company from "../data/company.json";

export async function GET(context) {
	const posts = await getDevlogEntries();
	return rss({
		title: `${company.name} | Devlog`,
		description: "News and devlog posts from the KOKOAU indie game studio.",
		site: context.site,
		items: posts.map((post) => ({
			title: post.itchGame ? `${post.itchGame}: ${post.title}` : post.title,
			pubDate: post.date,
			description: post.summary,
			link: post.href
		})),
		customData: `<language>en-us</language>`,
		trailingSlash: false // Match the site's URLs (trailingSlash: 'never' in astro.config.mjs)
	});
}
