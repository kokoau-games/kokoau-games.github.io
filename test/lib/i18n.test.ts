import { describe, expect, it } from "vitest";

import { isTranslated, langFromPath, localPath, otherLangPath } from "@/i18n";

describe("i18n paths", () => {
	it("detects the language from the path", () => {
		expect(langFromPath("/")).toBe("en");
		expect(langFromPath("/sk")).toBe("sk");
		expect(langFromPath("/sk.html")).toBe("sk");
		expect(langFromPath("/sk/games/zasah")).toBe("sk");
		expect(langFromPath("/skypilot")).toBe("en");
	});

	it("links to the same page in the other language when it exists", () => {
		expect(otherLangPath("/")).toEqual({ lang: "sk", href: "/sk" });
		expect(otherLangPath("/sk.html")).toEqual({ lang: "en", href: "/" });
		expect(otherLangPath("/games/zasah.html")).toEqual({ lang: "sk", href: "/sk/games/zasah" });
		expect(otherLangPath("/sk/press")).toEqual({ lang: "en", href: "/press" });
		expect(otherLangPath("/blog/some-post")).toEqual({ lang: "sk", href: "/sk" });
		expect(isTranslated("/team")).toBe(false);
		expect(localPath("sk", "/")).toBe("/sk");
	});
});
