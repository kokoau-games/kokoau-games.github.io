// English is the default (no prefix); Slovak pages live under /sk.
export type Lang = "en" | "sk";

/** Pages that exist in both languages (paths without the /sk prefix). */
const TRANSLATED = [/^\/$/, /^\/games$/, /^\/games\/[a-z0-9-]+$/, /^\/about$/, /^\/contact$/, /^\/press$/, /^\/privacy$/, /^\/unsubscribe$/];

export function langFromPath(pathname: string): Lang {
	return /^\/sk(\/|$|\.html)/.test(pathname) ? "sk" : "en";
}

/** "/games" -> "/sk/games" in Slovak; "/" -> "/sk". */
export function localPath(lang: Lang, path: string): string {
	if (lang === "en") return path;
	return path === "/" ? "/sk" : `/sk${path}`;
}

function basePath(pathname: string): string {
	const clean = pathname.replace(/\.html$/, "").replace(/\/index$/, "/").replace(/(.)\/+$/, "$1") || "/";
	return langFromPath(clean) === "sk" ? clean.replace(/^\/sk/, "") || "/" : clean;
}

/** True if this page exists in both languages. */
export function isTranslated(pathname: string): boolean {
	return TRANSLATED.some((r) => r.test(basePath(pathname)));
}

/** The same page in the other language, or that language's home page if it has no translation. */
export function otherLangPath(pathname: string): { lang: Lang; href: string } {
	const target: Lang = langFromPath(pathname) === "sk" ? "en" : "sk";
	return { lang: target, href: localPath(target, isTranslated(pathname) ? basePath(pathname) : "/") };
}

export const ui = {
	en: {
		nav: { home: "Home", games: "Games", devlog: "Devlog", press: "Press", about: "About", contact: "Contact", team: "Team" },
		switchLabel: "Slovensky",
		footer: {
			studio: "Studio",
			games: "Games",
			allItch: "All on itch.io",
			news: "News",
			legal: "Legal",
			privacy: "Privacy",
			tagline: "Indie games from Slovakia"
		},
		newsletter: {
			title: "Get the news first",
			text: "Steam and Google Play releases, new games and big updates. A few emails a year, no spam. Unsubscribe with one click.",
			placeholder: "your@email.com",
			button: "Subscribe",
			sending: "Sending…",
			done: "Thanks! You are on the list.",
			invalid: "That email address does not look right.",
			error: "Something went wrong. Try again later.",
			privacy: "We store only your email address. See the",
			privacyLink: "privacy policy"
		}
	},
	sk: {
		nav: { home: "Domov", games: "Hry", devlog: "Devlog", press: "Pre médiá", about: "O nás", contact: "Kontakt", team: "Tím" },
		switchLabel: "English",
		footer: {
			studio: "Štúdio",
			games: "Hry",
			allItch: "Všetko na itch.io",
			news: "Novinky",
			legal: "Právne",
			privacy: "Ochrana súkromia",
			tagline: "Indie hry zo Slovenska"
		},
		newsletter: {
			title: "Novinky ako prvý",
			text: "Vydanie na Steame a Google Play, nové hry a veľké aktualizácie. Pár e-mailov do roka, žiadny spam. Odhlásenie jedným klikom.",
			placeholder: "tvoj@email.sk",
			button: "Odoberať",
			sending: "Odosielam…",
			done: "Vďaka! Si v zozname.",
			invalid: "Táto e-mailová adresa nevyzerá správne.",
			error: "Niečo sa pokazilo. Skús to neskôr.",
			privacy: "Ukladáme len tvoju e-mailovú adresu. Viac v",
			privacyLink: "zásadách ochrany súkromia"
		}
	}
} as const;

/** Date like "15 Dec 2026" / "15. 12. 2026". */
export function formatDate(lang: Lang, date: Date, timeZone?: string): string {
	return date.toLocaleDateString(lang === "sk" ? "sk-SK" : "en-GB", { day: "numeric", month: lang === "sk" ? "numeric" : "short", year: "numeric", timeZone });
}
