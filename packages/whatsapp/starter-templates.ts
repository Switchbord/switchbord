// ---------------------------------------------------------------------------
// GB Viaggi starter WhatsApp templates (BORD-318 + BORD-319)
// ---------------------------------------------------------------------------
//
// 8 UTILITY templates (BORD-318) + 5 MARKETING templates (BORD-319), defined
// as Meta Graph API createTemplate inputs (see `createMetaTemplate` in
// ./templates.ts). Each entry carries one language variant — most templates
// are defined for both Italian ("it") and English ("en"). Language codes use
// the 2-letter form that WhatsApp expects for template submission.
//
// Pitfalls baked in:
//  - category is UPPERCASE (UTILITY, MARKETING, AUTHENTICATION)
//  - template names are lowercase with underscores only (Meta requirement)
//  - quick-reply buttons: max 3 per template
//  - URL buttons: max 2 per template
//  - one language = one template submission to Meta (Meta stores variants
//    keyed by (name, language))
// ---------------------------------------------------------------------------

import type { MetaTemplateCreateInput } from "./templates";

/**
 * A starter template definition matching the Meta createTemplate input shape.
 * `components` follows Meta's message_templates payload:
 *   - { type: "BODY", text, example? }
 *   - { type: "FOOTER", text }
 *   - { type: "BUTTONS", buttons: [ ... ] }
 */
export type StarterTemplate = MetaTemplateCreateInput;

// ---------------------------------------------------------------------------
// UTILITY (BORD-318) — 8 templates (IT + EN where applicable)
// ---------------------------------------------------------------------------

const utilityTemplates: readonly StarterTemplate[] = [
	// 1. invoice_ready — IT
	{
		name: "invoice_ready",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, la tua fattura per il viaggio a {{2}} è pronta. Visualizzala: {{3}}",
				example: {
					body_text: [["Marco", "Parigi", "https://example.com/f/123"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 1. invoice_ready — EN
	{
		name: "invoice_ready",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, your invoice for trip to {{2}} is ready. View: {{3}}",
				example: {
					body_text: [["Marco", "Paris", "https://example.com/f/123"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},

	// 2. quote_ready — IT (URL button "Apri preventivo")
	{
		name: "quote_ready",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, il preventivo per {{2}} è pronto. Visualizza: {{3}}. Valido fino al {{4}}",
				example: {
					body_text: [
						["Marco", "Parigi", "https://example.com/q/123", "31/12/2025"],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Apri preventivo",
						url: "https://example.com/q/{{1}}",
						example: ["https://example.com/q/123"],
					},
				],
			},
		],
	},
	// 2. quote_ready — EN (URL button "Open quote")
	{
		name: "quote_ready",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, your quote for {{2}} is ready. View: {{3}}. Valid until {{4}}",
				example: {
					body_text: [
						["Marco", "Paris", "https://example.com/q/123", "2025-12-31"],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Open quote",
						url: "https://example.com/q/{{1}}",
						example: ["https://example.com/q/123"],
					},
				],
			},
		],
	},

	// 3. booking_confirmed — IT
	{
		name: "booking_confirmed",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "{{1}}, il tuo viaggio a {{2}} del {{3}} è confermato. Riferimento: {{4}}",
				example: {
					body_text: [["Marco", "Parigi", "15/06/2025", "GBV-12345"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 3. booking_confirmed — EN
	{
		name: "booking_confirmed",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "{{1}}, your trip to {{2}} on {{3}} is confirmed. Reference: {{4}}",
				example: {
					body_text: [["Marco", "Paris", "2025-06-15", "GBV-12345"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},

	// 4. departure_reminder — IT
	{
		name: "departure_reminder",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "La partenza per {{1}} è tra {{2}} giorni. Check-in: {{3}}",
				example: {
					body_text: [["Parigi", "3", "https://example.com/checkin/123"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 4. departure_reminder — EN
	{
		name: "departure_reminder",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Your departure to {{1}} is in {{2}} days. Check-in: {{3}}",
				example: {
					body_text: [["Paris", "3", "https://example.com/checkin/123"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},

	// 5. payment_reminder — IT (URL button "Paga ora")
	{
		name: "payment_reminder",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Promemoria: il saldo di {{1}} per il viaggio a {{2}} scade il {{3}}",
				example: { body_text: [["€250", "Parigi", "31/05/2025"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Paga ora",
						url: "https://example.com/pay/{{1}}",
						example: ["https://example.com/pay/123"],
					},
				],
			},
		],
	},
	// 5. payment_reminder — EN (URL button "Pay now")
	{
		name: "payment_reminder",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Reminder: the balance of {{1}} for your trip to {{2}} is due on {{3}}",
				example: { body_text: [["€250", "Paris", "2025-05-31"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Pay now",
						url: "https://example.com/pay/{{1}}",
						example: ["https://example.com/pay/123"],
					},
				],
			},
		],
	},

	// 6. document_request — IT
	{
		name: "document_request",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ci serve una copia del tuo {{1}} per finalizzare il viaggio a {{2}}",
				example: { body_text: [["passaporto", "Parigi"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 6. document_request — EN
	{
		name: "document_request",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "We need a copy of your {{1}} to finalize your trip to {{2}}",
				example: { body_text: [["passport", "Paris"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},

	// 7. post_stay_feedback_request — IT (QUICK_REPLY × 3)
	{
		name: "post_stay_feedback_request",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Com'è stato il soggiorno a {{1}}? Raccontacelo in 1 minuto: {{2}}",
				example: {
					body_text: [["Parigi", "https://example.com/feedback/123"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Bene" },
					{ type: "QUICK_REPLY", text: "Così così" },
					{ type: "QUICK_REPLY", text: "Male" },
				],
			},
		],
	},
	// 7. post_stay_feedback_request — EN
	{
		name: "post_stay_feedback_request",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "How was your stay in {{1}}? Tell us in 1 minute: {{2}}",
				example: { body_text: [["Paris", "https://example.com/feedback/123"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Great" },
					{ type: "QUICK_REPLY", text: "Okay" },
					{ type: "QUICK_REPLY", text: "Bad" },
				],
			},
		],
	},

	// 8. cancellation_confirmed — IT
	{
		name: "cancellation_confirmed",
		language: "it",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Cancellazione per il viaggio a {{1}} confermata. Rimborso: {{2}}",
				example: { body_text: [["Parigi", "€250"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 8. cancellation_confirmed — EN
	{
		name: "cancellation_confirmed",
		language: "en",
		category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Cancellation for your trip to {{1}} confirmed. Refund: {{2}}",
				example: { body_text: [["Paris", "€250"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
];

// ---------------------------------------------------------------------------
// MARKETING (BORD-319) — 5 templates (IT + EN where applicable)
// ---------------------------------------------------------------------------

const marketingTemplates: readonly StarterTemplate[] = [
	// 1. winback_offstream_offer — IT (QUICK_REPLY × 3, includes opt-out)
	{
		name: "winback_offstream_offer",
		language: "it",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, com'è stato il tuo soggiorno a {{2}} nel 2024? Ci sei mancato l'anno scorso. Ecco una promozione esclusiva per te: {{3}}",
				example: {
					body_text: [["Marco", "Parigi", "https://example.com/promo/winback"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Dimmi di più" },
					{ type: "QUICK_REPLY", text: "Forse più tardi" },
					{ type: "QUICK_REPLY", text: "Non scrivetemi più" },
				],
			},
		],
	},
	// 1. winback_offstream_offer — EN
	{
		name: "winback_offstream_offer",
		language: "en",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, how was your 2024 stay in {{2}}? We missed you last year. Here's an exclusive offer for you: {{3}}",
				example: {
					body_text: [["Marco", "Paris", "https://example.com/promo/winback"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Tell me more" },
					{ type: "QUICK_REPLY", text: "Maybe later" },
					{ type: "QUICK_REPLY", text: "Stop messaging me" },
				],
			},
		],
	},

	// 2. summer_holiday_prompt — IT (QUICK_REPLY × 3)
	{
		name: "summer_holiday_prompt",
		language: "it",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, hai già prenotato le vacanze estive? Offerte early bird per destinazioni come {{2}}",
				example: { body_text: [["Marco", "Sardegna, Grecia, Spagna"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Mostrami" },
					{ type: "QUICK_REPLY", text: "Già prenotato" },
					{ type: "QUICK_REPLY", text: "Non quest'anno" },
				],
			},
		],
	},
	// 2. summer_holiday_prompt — EN
	{
		name: "summer_holiday_prompt",
		language: "en",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, have you booked your summer holiday yet? Early bird offers for destinations like {{2}}",
				example: { body_text: [["Marco", "Sardinia, Greece, Spain"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Show me" },
					{ type: "QUICK_REPLY", text: "Already booked" },
					{ type: "QUICK_REPLY", text: "Not this year" },
				],
			},
		],
	},

	// 3. referral_ask — IT (URL button: share link)
	{
		name: "referral_ask",
		language: "it",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Grazie per aver viaggiato con noi {{1}}! Conosci qualcuno a cui piacerebbe {{2}}? Invita un amico e ricevete entrambi 50€ di sconto.",
				example: { body_text: [["Marco", "un weekend a Parigi"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Invita un amico",
						url: "https://example.com/referral/{{1}}",
						example: ["https://example.com/referral/abc123"],
					},
				],
			},
		],
	},
	// 3. referral_ask — EN
	{
		name: "referral_ask",
		language: "en",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Thanks for traveling with us {{1}}! Know someone who'd love {{2}}? Invite a friend and you both get €50 off.",
				example: { body_text: [["Marco", "a weekend in Paris"]] },
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Invite a friend",
						url: "https://example.com/referral/{{1}}",
						example: ["https://example.com/referral/abc123"],
					},
				],
			},
		],
	},

	// 4. flash_sale — IT
	{
		name: "flash_sale",
		language: "it",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Solo 48h: {{1}}% di sconto sui viaggi a {{2}}. Prenota entro {{3}}. Codice {{4}}",
				example: {
					body_text: [["20", "Parigi", "15/05/2025", "FLASH20"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 4. flash_sale — EN
	{
		name: "flash_sale",
		language: "en",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "48h only: {{1}}% off trips to {{2}}. Book by {{3}}. Code {{4}}",
				example: {
					body_text: [["20", "Paris", "2025-05-15", "FLASH20"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},

	// 5. seasonal_campaign — IT (fully dynamic: operator-filled)
	{
		name: "seasonal_campaign",
		language: "it",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "{{1}}, {{2}}",
				example: {
					body_text: [
						[
							"Ciao Marco",
							"scopri le nostre offerte di primavera: fino al 30% di sconto sulle destinazioni più richieste.",
						],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 5. seasonal_campaign — EN
	{
		name: "seasonal_campaign",
		language: "en",
		category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "{{1}}, {{2}}",
				example: {
					body_text: [
						[
							"Hi Marco",
							"check out our spring offers: up to 30% off our top destinations.",
						],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
];

// ---------------------------------------------------------------------------
// Public barrel
// ---------------------------------------------------------------------------

/**
 * The full GB Viaggi starter pack: 8 UTILITY + 5 MARKETING template
 * definitions, each in Italian and English where applicable.
 *
 * Total entries = 13 logical templates × (usually) 2 languages = 26 definitions.
 * Feed each entry straight into `createMetaTemplate(accessToken, wabaId, entry)`.
 */
export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
	...utilityTemplates,
	...marketingTemplates,
];

/** UTILITY-only subset (BORD-318). */
export const STARTER_UTILITY_TEMPLATES: readonly StarterTemplate[] =
	utilityTemplates;

/** MARKETING-only subset (BORD-319). */
export const STARTER_MARKETING_TEMPLATES: readonly StarterTemplate[] =
	marketingTemplates;
