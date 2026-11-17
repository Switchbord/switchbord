import type { CampaignMetadataV1 } from "@repo/domain";

/**
 * Campaign reply-button routes created by the broadcast composer (BORD-1105).
 *
 * The button ids and actions are the routing contract (the webhook matches the
 * button payload id, see executeCampaignResponseRouteInSupabase); only the
 * labels are copy. Labels come from the `campaigns.responseRoutes` messages in
 * apps/app/messages/<locale>.json and fall back to English when the active
 * locale has no translation. The label is stored on the campaign and used as
 * the button title when an inbound reply carries none.
 */

type ResponseRoutes = NonNullable<CampaignMetadataV1["responseRoutes"]>;
type ResponseRoute = NonNullable<ResponseRoutes[keyof ResponseRoutes]>;

export const CAMPAIGN_RESPONSE_ROUTES_NAMESPACE = "campaigns.responseRoutes";

const FUTURA_RESPONSE_ROUTE_ACTIONS = {
	futura_not_booked: [
		{ type: "tag_contact", tagLabel: "futura_not_booked" },
		{ type: "open_conversation", queue: "sales" },
	],
	futura_already_booked: [
		{ type: "tag_contact", tagLabel: "futura_already_booked" },
	],
	marketing_opt_out: [{ type: "record_opt_out", reason: "marketing_button" }],
} as const satisfies Partial<
	Record<keyof ResponseRoutes, ResponseRoute["actions"]>
>;

export type FuturaResponseButtonId = keyof typeof FUTURA_RESPONSE_ROUTE_ACTIONS;

/** English copy; must match campaigns.responseRoutes in messages/en.json. */
export const FUTURA_RESPONSE_BUTTON_ENGLISH_LABELS: Readonly<
	Record<FuturaResponseButtonId, string>
> = {
	futura_not_booked: "I haven't booked yet",
	futura_already_booked: "I've already booked",
	marketing_opt_out: "Don't contact me again",
};

/** The subset of a next-intl translator this module needs. */
export interface ResponseRouteTranslator {
	(key: FuturaResponseButtonId): string;
	has(key: FuturaResponseButtonId): boolean;
}

/**
 * Builds the composer's reply-button routes with labels in the translator's
 * locale. Pass `null` (no i18n context) to get the English labels.
 */
export const buildFuturaResponseRoutes = (
	translate: ResponseRouteTranslator | null,
): ResponseRoutes => {
	const label = (buttonId: FuturaResponseButtonId) =>
		translate?.has(buttonId)
			? translate(buttonId)
			: FUTURA_RESPONSE_BUTTON_ENGLISH_LABELS[buttonId];

	return {
		futura_not_booked: {
			label: label("futura_not_booked"),
			actions: [...FUTURA_RESPONSE_ROUTE_ACTIONS.futura_not_booked],
		},
		futura_already_booked: {
			label: label("futura_already_booked"),
			actions: [...FUTURA_RESPONSE_ROUTE_ACTIONS.futura_already_booked],
		},
		marketing_opt_out: {
			label: label("marketing_opt_out"),
			actions: [...FUTURA_RESPONSE_ROUTE_ACTIONS.marketing_opt_out],
		},
	};
};
