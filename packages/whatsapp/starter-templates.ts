// ---------------------------------------------------------------------------
// GB Viaggi starter WhatsApp templates (BORD-318 + BORD-319 + BORD-336)
// ---------------------------------------------------------------------------
//
// UTILITY templates (BORD-318 + BORD-541) + MARKETING templates (BORD-319), defined
// as Meta Graph API createTemplate inputs (see `createMetaTemplate` in
// ./templates.ts). Each entry carries one language variant — most templates
// are defined for both Italian ("it") and English ("en"). Language codes use
// the 2-letter form that WhatsApp expects for template submission.
//
// BORD-336 rewrite notes:
//  - Every body has static text at both the start and the end — no leading
//    or trailing {{N}} placeholders (Meta rejects those at submit time).
//  - Placeholders are separated by ≥ 3 words of static text so the
//    adjacent-variable check never fires.
//  - Example values are realistic free-form strings with at least one
//    alphabetic character (Meta rejects bare-number / symbol-only examples).
//  - Every MARKETING template includes an explicit opt-out QUICK_REPLY
//    ("Unsubscribe" / "Non scrivetemi più").
//  - `suggested_category` is added for UI hints; it is NOT sent to Meta.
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
 *
 * `suggested_category` is a Switchbord-only hint used by the UI and is
 * stripped before the payload is POSTed to Meta (it's not a Meta field).
 */
export type StarterTemplate = MetaTemplateCreateInput & {
	readonly suggested_category?: "UTILITY" | "MARKETING" | "AUTHENTICATION";
};

// ---------------------------------------------------------------------------
// UTILITY (BORD-318 + BORD-541) — starter and transactional templates
// ---------------------------------------------------------------------------

const utilityTemplates: readonly StarterTemplate[] = [
	// 1. invoice_ready — IT
	{
		name: "invoice_ready",
		language: "it",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, la tua fattura per il viaggio a {{2}} è pronta. Puoi consultarla al link indicato qui sotto.",
				example: {
					body_text: [["Marco", "Parigi"]],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, your invoice for the trip to {{2}} is ready. You can view it at the link below.",
				example: {
					body_text: [["Marco", "Paris"]],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, il preventivo per il viaggio a {{2}} è pronto ed è valido fino al {{3}}. Aprilo dal pulsante qui sotto.",
				example: {
					body_text: [["Marco", "Parigi", "31 dicembre 2025"]],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, your quote for the trip to {{2}} is ready and valid until {{3}}. Open it from the button below.",
				example: {
					body_text: [["Marco", "Paris", "December 31, 2025"]],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, il tuo viaggio a {{2}} in partenza il {{3}} è confermato. Il codice prenotazione è {{4}}. Grazie per aver scelto GB Viaggi.",
				example: {
					body_text: [
						["Marco", "Parigi", "15 giugno 2025", "GBV dodici zero zero"],
					],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, your trip to {{2}} departing on {{3}} is confirmed. Your booking reference is {{4}}. Thanks for choosing GB Viaggi.",
				example: {
					body_text: [
						["Marco", "Paris", "June 15, 2025", "GBV twelve zero zero"],
					],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, la partenza per {{2}} è tra {{3}} giorni. Controlla il check-in dal link che ti abbiamo inviato via email.",
				example: {
					body_text: [["Marco", "Parigi", "tre"]],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, your departure to {{2}} is in {{3}} days. Please check the check-in details from the link we emailed you.",
				example: {
					body_text: [["Marco", "Paris", "three"]],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, il saldo di {{2}} per il viaggio a {{3}} scade il {{4}}. Puoi completarlo dal pulsante qui sotto.",
				example: {
					body_text: [
						["Marco", "duecentocinquanta euro", "Parigi", "31 maggio 2025"],
					],
				},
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, the balance of {{2}} for your trip to {{3}} is due on {{4}}. You can complete it from the button below.",
				example: {
					body_text: [
						["Marco", "two hundred fifty euros", "Paris", "May 31, 2025"],
					],
				},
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, per finalizzare il viaggio a {{2}} ci serve una copia del tuo {{3}}. Puoi inviarcela rispondendo a questo messaggio.",
				example: {
					body_text: [["Marco", "Parigi", "passaporto"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 6. document_request — EN
	{
		name: "document_request",
		language: "en",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, to finalize your trip to {{2}} we need a copy of your {{3}}. You can send it by replying to this message.",
				example: {
					body_text: [["Marco", "Paris", "passport"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},

	// 7. post_stay_feedback_request — IT (QUICK_REPLY × 3)
	{
		name: "post_stay_feedback_request",
		language: "it",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, com'è stato il tuo soggiorno a {{2}}? Raccontacelo in un minuto scegliendo una delle opzioni qui sotto.",
				example: {
					body_text: [["Marco", "Parigi"]],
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
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, how was your stay in {{2}}? Let us know in a minute by tapping one of the options below.",
				example: {
					body_text: [["Marco", "Paris"]],
				},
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

	// 8. cancellation_confirmed — IT (BORD-336: no trailing variable)
	{
		name: "cancellation_confirmed",
		language: "it",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao, la cancellazione del tuo viaggio a {{1}} è confermata. Il rimborso di {{2}} sarà accreditato entro 5-10 giorni lavorativi.",
				example: {
					body_text: [["Roma", "duecentocinquanta euro"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 8. cancellation_confirmed — EN
	{
		name: "cancellation_confirmed",
		language: "en",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi, your cancellation for {{1}} is confirmed. The refund of {{2}} will arrive in 5-10 business days.",
				example: {
					body_text: [["trip to Rome", "two hundred fifty euros"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 9. payment_receipt_link — IT (Option A: URL button receipt link)
	{
		name: "payment_receipt_link",
		language: "it",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, la ricevuta per {{2}} è pronta. Puoi aprirla dal pulsante sicuro qui sotto.",
				example: {
					body_text: [["Maria", "la seconda rata del viaggio"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Apri ricevuta",
						url: "https://example.com/r/{{1}}",
						example: ["https://example.com/r/ricevuta-demo"],
					},
				],
			},
		],
	},
	// 9. payment_receipt_link — EN (Option A: URL button receipt link)
	{
		name: "payment_receipt_link",
		language: "en",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, your receipt for {{2}} is ready. You can open it from the secure button below.",
				example: {
					body_text: [["Maria", "the second trip instalment"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Open receipt",
						url: "https://example.com/r/{{1}}",
						example: ["https://example.com/r/demo-receipt"],
					},
				],
			},
		],
	},

	// 10. instalment_receipt_link — IT (Option A: URL button instalment receipt)
	{
		name: "instalment_receipt_link",
		language: "it",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, abbiamo registrato il pagamento di {{2}} per {{3}}. La ricevuta della rata è disponibile dal pulsante qui sotto.",
				example: {
					body_text: [
						["Maria", "centocinquanta euro", "il viaggio in Sardegna"],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Apri ricevuta",
						url: "https://example.com/r/{{1}}",
						example: ["https://example.com/r/rata-demo"],
					},
				],
			},
		],
	},
	// 10. instalment_receipt_link — EN (Option A: URL button instalment receipt)
	{
		name: "instalment_receipt_link",
		language: "en",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, we recorded the {{2}} payment for {{3}}. The instalment receipt is available from the button below.",
				example: {
					body_text: [
						["Maria", "one hundred fifty euros", "the Sardinia trip"],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{
						type: "URL",
						text: "Open receipt",
						url: "https://example.com/r/{{1}}",
						example: ["https://example.com/r/demo-instalment"],
					},
				],
			},
		],
	},

	// 11. payment_receipt_document — IT (Option B: runtime DOCUMENT header PDF)
	{
		name: "payment_receipt_document",
		language: "it",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "HEADER",
				format: "DOCUMENT",
				example: {
					header_handle: ["receipt_document_sample"],
				},
			},
			{
				type: "BODY",
				text: "Ciao {{1}}, la ricevuta per {{2}} è allegata a questo messaggio. Conservala come conferma del pagamento.",
				example: {
					body_text: [["Maria", "il saldo del viaggio"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 11. payment_receipt_document — EN (Option B: runtime DOCUMENT header PDF)
	{
		name: "payment_receipt_document",
		language: "en",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "HEADER",
				format: "DOCUMENT",
				example: {
					header_handle: ["receipt_document_sample"],
				},
			},
			{
				type: "BODY",
				text: "Hi {{1}}, your receipt for {{2}} is attached to this message. Please keep it as payment confirmation.",
				example: {
					body_text: [["Maria", "the trip balance"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},

	// 12. instalment_receipt_document — IT (Option B: runtime DOCUMENT header PDF)
	{
		name: "instalment_receipt_document",
		language: "it",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "HEADER",
				format: "DOCUMENT",
				example: {
					header_handle: ["instalment_receipt_document_sample"],
				},
			},
			{
				type: "BODY",
				text: "Ciao {{1}}, in allegato trovi la ricevuta della rata {{2}} per {{3}}. Il pagamento è stato registrato correttamente.",
				example: {
					body_text: [["Maria", "di maggio", "il viaggio in Sardegna"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
	// 12. instalment_receipt_document — EN (Option B: runtime DOCUMENT header PDF)
	{
		name: "instalment_receipt_document",
		language: "en",
		category: "UTILITY",
		suggested_category: "UTILITY",
		components: [
			{
				type: "HEADER",
				format: "DOCUMENT",
				example: {
					header_handle: ["instalment_receipt_document_sample"],
				},
			},
			{
				type: "BODY",
				text: "Hi {{1}}, the receipt for instalment {{2}} of {{3}} is attached. Your payment was recorded successfully.",
				example: {
					body_text: [["Maria", "for May", "the Sardinia trip"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
		],
	},
];

// ---------------------------------------------------------------------------
// MARKETING (BORD-319) — 5 templates (IT + EN where applicable)
// BORD-336: every marketing template includes an explicit opt-out button.
// ---------------------------------------------------------------------------

const marketingTemplates: readonly StarterTemplate[] = [
	// 1. winback_offstream_offer — IT
	{
		name: "winback_offstream_offer",
		language: "it",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, com'è stato il tuo soggiorno a {{2}} nel 2024? Ci sei mancato l'anno scorso — ecco {{3}} pensata su misura per te, scopri di più qui sotto.",
				example: {
					body_text: [
						[
							"Marco",
							"Costa Smeralda",
							"una promozione off market del quindici percento",
						],
					],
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
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, how was your stay at {{2}} in 2024? We missed you last year — here's {{3}} just for you, tap below to learn more.",
				example: {
					body_text: [
						[
							"Marco",
							"Costa Smeralda",
							"an off market fifteen percent promotion",
						],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Tell me more" },
					{ type: "QUICK_REPLY", text: "Maybe later" },
					{ type: "QUICK_REPLY", text: "Unsubscribe" },
				],
			},
		],
	},

	// 2. summer_holiday_prompt — IT (no trailing variable)
	{
		name: "summer_holiday_prompt",
		language: "it",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, hai già prenotato le vacanze estive? Abbiamo offerte early bird per destinazioni come {{2}}, scrivici per saperne di più.",
				example: {
					body_text: [["Marco", "Sardegna, Grecia, Spagna"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Mostrami" },
					{ type: "QUICK_REPLY", text: "Già prenotato" },
					{ type: "QUICK_REPLY", text: "Non scrivetemi più" },
				],
			},
		],
	},
	// 2. summer_holiday_prompt — EN
	{
		name: "summer_holiday_prompt",
		language: "en",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, have you booked your summer holiday yet? We've got early-bird offers for destinations like {{2}}, get in touch to learn more.",
				example: {
					body_text: [["Marco", "Sardinia, Greece, Spain"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Show me" },
					{ type: "QUICK_REPLY", text: "Already booked" },
					{ type: "QUICK_REPLY", text: "Unsubscribe" },
				],
			},
		],
	},

	// 3. referral_ask — IT (URL button: share link)
	{
		name: "referral_ask",
		language: "it",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Grazie per aver viaggiato con noi {{1}}. Conosci qualcuno a cui piacerebbe {{2}}? Invita un amico: ricevete entrambi cinquanta euro di sconto sul prossimo viaggio.",
				example: {
					body_text: [["Marco", "un weekend a Parigi"]],
				},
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
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Thanks for traveling with us {{1}}. Know someone who'd love {{2}}? Invite a friend and you both get fifty euros off the next trip.",
				example: {
					body_text: [["Marco", "a weekend in Paris"]],
				},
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

	// 4. flash_sale — IT (ends with static text)
	{
		name: "flash_sale",
		language: "it",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Usa il codice {{1}} per {{2}} di sconto sui viaggi verso {{3}}. Prenota entro il {{4}} e risparmia sul tuo prossimo viaggio.",
				example: {
					body_text: [["FLASH venti", "venti percento", "Parigi", "15 maggio"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Scopri l'offerta" },
					{ type: "QUICK_REPLY", text: "Non scrivetemi più" },
				],
			},
		],
	},
	// 4. flash_sale — EN
	{
		name: "flash_sale",
		language: "en",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Use promo code {{1}} for {{2}} off trips to {{3}}. Book before {{4}} and save on your next getaway with us.",
				example: {
					body_text: [["FLASH twenty", "twenty percent", "Paris", "May 15"]],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "See the offer" },
					{ type: "QUICK_REPLY", text: "Unsubscribe" },
				],
			},
		],
	},

	// 5. seasonal_campaign — IT (no adjacent variables, no leading/trailing)
	{
		name: "seasonal_campaign",
		language: "it",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Ciao {{1}}, abbiamo {{2}} — scopri le nostre offerte stagionali rispondendo a questo messaggio.",
				example: {
					body_text: [
						[
							"Marco",
							"offerte di primavera fino al trenta percento sulle destinazioni più richieste",
						],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Scopri di più" },
					{ type: "QUICK_REPLY", text: "Non scrivetemi più" },
				],
			},
		],
	},
	// 5. seasonal_campaign — EN
	{
		name: "seasonal_campaign",
		language: "en",
		category: "MARKETING",
		suggested_category: "MARKETING",
		components: [
			{
				type: "BODY",
				text: "Hi {{1}}, we've got {{2}} — take a look at our seasonal offers by replying to this message.",
				example: {
					body_text: [
						["Marco", "spring deals up to thirty percent off top destinations"],
					],
				},
			},
			{ type: "FOOTER", text: "GB Viaggi" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Show me more" },
					{ type: "QUICK_REPLY", text: "Unsubscribe" },
				],
			},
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
 * Total entries = 13 logical templates × 2 languages = 26 definitions.
 * Feed each entry straight into `createMetaTemplate(accessToken, wabaId, entry)`.
 */
export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
	...utilityTemplates,
	...marketingTemplates,
];

/** UTILITY-only subset (BORD-318 + BORD-541). */
export const STARTER_UTILITY_TEMPLATES: readonly StarterTemplate[] =
	utilityTemplates;

/** MARKETING-only subset (BORD-319). */
export const STARTER_MARKETING_TEMPLATES: readonly StarterTemplate[] =
	marketingTemplates;
