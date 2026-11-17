// BORD-1105: the broadcast composer hard-coded its reply-button labels in
// Italian for every workspace. Labels now come from the next-intl messages in
// all 7 locales, fall back to English, and the Italian copy stays exact.

import { type AbstractIntlMessages, createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import de from "../messages/de.json";
import en from "../messages/en.json";
import es from "../messages/es.json";
import fr from "../messages/fr.json";
import itMessages from "../messages/it.json";
import pt from "../messages/pt.json";
import zh from "../messages/zh.json";
import {
	buildFuturaResponseRoutes,
	CAMPAIGN_RESPONSE_ROUTES_NAMESPACE,
	FUTURA_RESPONSE_BUTTON_ENGLISH_LABELS,
	type ResponseRouteTranslator,
} from "./campaign-response-routes";

const LOCALES: Record<string, AbstractIntlMessages> = {
	de,
	en,
	es,
	fr,
	it: itMessages,
	pt,
	zh,
};

const BUTTON_IDS = [
	"futura_not_booked",
	"futura_already_booked",
	"marketing_opt_out",
] as const;

const translatorFor = (locale: string, messages: AbstractIntlMessages) =>
	createTranslator({
		locale,
		messages,
		namespace: CAMPAIGN_RESPONSE_ROUTES_NAMESPACE,
		onError: () => undefined,
	} as never) as unknown as ResponseRouteTranslator;

const labelsFor = (translate: ResponseRouteTranslator | null) => {
	const routes = buildFuturaResponseRoutes(translate);
	return Object.fromEntries(
		BUTTON_IDS.map((id) => [id, routes[id]?.label]),
	) as Record<(typeof BUTTON_IDS)[number], string>;
};

describe("campaign reply-button routes", () => {
	it("renders English labels for en", () => {
		expect(labelsFor(translatorFor("en", en))).toEqual({
			futura_not_booked: "I haven't booked yet",
			futura_already_booked: "I've already booked",
			marketing_opt_out: "Don't contact me again",
		});
	});

	it("keeps the Italian copy exact for it", () => {
		expect(labelsFor(translatorFor("it", itMessages))).toEqual({
			futura_not_booked: "Non ho ancora prenotato",
			futura_already_booked: "Ho già prenotato",
			marketing_opt_out: "Non contattatemi più",
		});
	});

	it("falls back to English when the locale has no translation", () => {
		expect(labelsFor(translatorFor("de", {}))).toEqual(
			FUTURA_RESPONSE_BUTTON_ENGLISH_LABELS,
		);
		expect(
			labelsFor(
				translatorFor("fr", {
					campaigns: { responseRoutes: { futura_not_booked: "Pas encore" } },
				}),
			),
		).toEqual({
			...FUTURA_RESPONSE_BUTTON_ENGLISH_LABELS,
			futura_not_booked: "Pas encore",
		});
	});

	it("falls back to English without an i18n context", () => {
		expect(labelsFor(null)).toEqual(FUTURA_RESPONSE_BUTTON_ENGLISH_LABELS);
	});

	it("keeps the English fallback in sync with messages/en.json", () => {
		expect(
			(en as { campaigns?: { responseRoutes?: unknown } }).campaigns
				?.responseRoutes,
		).toEqual(FUTURA_RESPONSE_BUTTON_ENGLISH_LABELS);
	});

	it.each(
		Object.entries(LOCALES),
	)("%s defines every reply-button label", (_locale, messages) => {
		const translate = translatorFor(_locale, messages);
		for (const id of BUTTON_IDS) {
			expect(translate.has(id), id).toBe(true);
			expect(translate(id).trim().length, id).toBeGreaterThan(0);
		}
	});

	it("keeps the routing actions unchanged in every locale", () => {
		const expectedActions = {
			futura_not_booked: [
				{ type: "tag_contact", tagLabel: "futura_not_booked" },
				{ type: "open_conversation", queue: "sales" },
			],
			futura_already_booked: [
				{ type: "tag_contact", tagLabel: "futura_already_booked" },
			],
			marketing_opt_out: [
				{ type: "record_opt_out", reason: "marketing_button" },
			],
		};
		for (const [locale, messages] of Object.entries(LOCALES)) {
			const routes = buildFuturaResponseRoutes(translatorFor(locale, messages));
			expect(Object.keys(routes)).toEqual([...BUTTON_IDS]);
			for (const id of BUTTON_IDS) {
				expect(routes[id]?.actions, `${locale}:${id}`).toEqual(
					expectedActions[id],
				);
			}
		}
	});
});
