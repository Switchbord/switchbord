import { describe, expect, it } from "vitest";
import de from "../messages/de.json";
import en from "../messages/en.json";
import es from "../messages/es.json";
import fr from "../messages/fr.json";
import itMessages from "../messages/it.json";
import pt from "../messages/pt.json";
import zh from "../messages/zh.json";

type JsonObject = Record<string, unknown>;

const locales = {
	de,
	en,
	es,
	fr,
	it: itMessages,
	pt,
	zh,
} as const satisfies Record<string, JsonObject>;

const requiredMobileDetailKeys = [
	"attach",
	"backToList",
	"composePlaceholder",
	"noTemplate",
	"optionalCaptionPlaceholder",
	"retry",
	"send",
	"sendingMessages",
	"template",
	"viewContactInfo",
] as const;

const requiredMobileContactKeys = ["backToConversation"] as const;

const readPath = (messages: JsonObject, path: readonly string[]) =>
	path.reduce<unknown>((value, segment) => {
		if (!value || typeof value !== "object") return undefined;
		return (value as JsonObject)[segment];
	}, messages);

describe("Inbox mobile i18n namespaces", () => {
	it("provides all keys used by the mobile conversation detail namespace", () => {
		for (const [locale, messages] of Object.entries(locales)) {
			for (const key of requiredMobileDetailKeys) {
				expect(
					readPath(messages, ["inbox", "mobile", "detail", key]),
					`${locale}: inbox.mobile.detail.${key}`,
				).toEqual(expect.any(String));
			}
		}
	});

	it("provides all keys used by the mobile contact namespace", () => {
		for (const [locale, messages] of Object.entries(locales)) {
			for (const key of requiredMobileContactKeys) {
				expect(
					readPath(messages, ["inbox", "mobile", "contact", key]),
					`${locale}: inbox.mobile.contact.${key}`,
				).toEqual(expect.any(String));
			}
		}
	});
});
