import type { Message } from "@repo/domain";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import messages from "../../messages/en.json";
import {
	areMessageBubblePropsEqual,
	FlowResponseBubble,
	isAiAuthoredMessage,
	MessageBubble,
	type MessageBubbleProps,
	parseWhatsAppTextFormatting,
} from "./message-bubble";

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

afterEach(() => cleanup());

const baseMessage = (overrides: Partial<Message> = {}): Message => ({
	id: "msg-1",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	body: "Hello",
	createdAt: "2026-04-26T12:00:00Z",
	...overrides,
});

const baseMessageBubbleProps = (
	overrides: Partial<MessageBubbleProps> = {},
): MessageBubbleProps => ({
	message: baseMessage(),
	isRunStart: true,
	isRunEnd: true,
	...overrides,
});

describe("areMessageBubblePropsEqual", () => {
	it("treats equivalent message snapshots and stable handlers as equal", () => {
		const onCopy = () => undefined;
		const prev = baseMessageBubbleProps({
			onCopy,
			message: baseMessage({
				media: {
					type: "image",
					url: "https://cdn.example.com/photo.jpg",
					caption: "Trip photo",
					mimeType: "image/jpeg",
				},
				meta: {
					clientMessageId: "local-1",
					flowResponseRedacted: { dates: "12-19 July" },
					mediaType: "image",
				},
			}),
		});
		const next = {
			...prev,
			message: baseMessage({
				media: {
					type: "image",
					url: "https://cdn.example.com/photo.jpg",
					caption: "Trip photo",
					mimeType: "image/jpeg",
				},
				meta: {
					clientMessageId: "local-1",
					flowResponseRedacted: { dates: "12-19 July" },
					mediaType: "image",
				},
			}),
		};

		expect(areMessageBubblePropsEqual(prev, next)).toBe(true);
	});

	it.each([
		["id", { id: "msg-2" }],
		["body", { body: "Updated" }],
		["direction", { direction: "outbound" as const }],
		["deliveryStatus", { deliveryStatus: "read" as const }],
		["sendMode", { sendMode: "template" as const }],
		["authorLabel", { authorLabel: "Agent" }],
		["createdAt", { createdAt: "2026-04-26T12:01:00Z" }],
		["providerMessageId", { providerMessageId: "wamid.123" }],
		["templateName", { templateName: "welcome" }],
	])("re-renders when %s changes", (_field, messageOverrides) => {
		const prev = baseMessageBubbleProps();
		const next = baseMessageBubbleProps({
			message: baseMessage(messageOverrides),
		});

		expect(areMessageBubblePropsEqual(prev, next)).toBe(false);
	});

	it.each([
		["deletedAt", { deletedAt: "2026-04-28T10:05:00.000Z" }],
		["deletedBy", { deletedBy: "operator-1" }],
		["errorCode", { errorCode: "131047" }],
		["interactiveReplyId", { interactiveReplyId: "button-1" }],
		["interactiveReplyTitle", { interactiveReplyTitle: "Confirm" }],
		[
			"interactiveReplyDescription",
			{ interactiveReplyDescription: "Detailed list row" },
		],
		["templateHeaderMediaId", { templateHeaderMediaId: "1497907428317696" }],
		[
			"templateButtons",
			{ templateButtons: [{ type: "QUICK_REPLY", text: "Sì" }] },
		],
		["mediaType", { mediaType: "unsupported" }],
		["clientMessageId", { clientMessageId: "local-2" }],
		["client_message_id", { client_message_id: "local-3" }],
		["replyKind", { replyKind: "interactive_flow" }],
		["flowResponseRedacted", { flowResponseRedacted: { party: "2 adults" } }],
		["flowResponseParseError", { flowResponseParseError: "bad-json" }],
		[
			"reactionTargetProviderMessageId",
			{ reactionTargetProviderMessageId: "wamid.target" },
		],
		["reactionEmoji", { reactionEmoji: "👍" }],
	])("re-renders when meta.%s changes", (_field, meta) => {
		const prev = baseMessageBubbleProps();
		const next = baseMessageBubbleProps({
			message: baseMessage({ meta }),
		});

		expect(areMessageBubblePropsEqual(prev, next)).toBe(false);
	});

	it.each([
		["type", { type: "video" as const }],
		["url", { url: "https://cdn.example.com/updated.jpg" }],
		["s3Key", { s3Key: "media/updated" }],
		["mimeType", { mimeType: "image/png" }],
		["sha256", { sha256: "abc123" }],
		["caption", { caption: "Updated caption" }],
		["filename", { filename: "updated.pdf" }],
		["sizeBytes", { sizeBytes: 1024 }],
	])("re-renders when media.%s changes", (_field, mediaOverrides) => {
		const prev = baseMessageBubbleProps({
			message: baseMessage({
				media: {
					type: "image",
					url: "https://cdn.example.com/photo.jpg",
				},
			}),
		});
		const next = baseMessageBubbleProps({
			message: baseMessage({
				media: {
					type: "image",
					url: "https://cdn.example.com/photo.jpg",
					...mediaOverrides,
				},
			}),
		});

		expect(areMessageBubblePropsEqual(prev, next)).toBe(false);
	});

	it("re-renders when run flags, media override, or handler identities change", () => {
		const handler = () => undefined;
		const mediaOverride = <div>grid</div>;
		const prev = baseMessageBubbleProps({
			onApproveDraft: handler,
			onDismissDraft: handler,
			onReply: handler,
			onCopy: handler,
			onReact: handler,
			onForward: handler,
			onSoftDelete: handler,
			onOpenLightbox: handler,
			mediaOverride,
		});

		expect(
			areMessageBubblePropsEqual(prev, { ...prev, isRunStart: false }),
		).toBe(false);
		expect(areMessageBubblePropsEqual(prev, { ...prev, isRunEnd: false })).toBe(
			false,
		);
		expect(
			areMessageBubblePropsEqual(prev, {
				...prev,
				mediaOverride: <div>grid</div>,
			}),
		).toBe(false);
		expect(
			areMessageBubblePropsEqual(prev, {
				...prev,
				onCopy: () => undefined,
			}),
		).toBe(false);
	});
});

describe("MessageBubble", () => {
	it("renders a descriptive faded placeholder for unsupported messages (BORD-414)", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "",
					meta: {
						mediaType: "unsupported",
						unsupported: {
							code: 131051,
							details: "Message type is currently not supported.",
						},
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const placeholder = container.querySelector("[data-message-unsupported]");
		expect(placeholder).toBeTruthy();
		expect(placeholder?.textContent).toBe(
			"Unsupported message: Message type is currently not supported.",
		);
		expect(placeholder?.className).toContain("italic");
		expect(placeholder?.className).toContain("text-muted-foreground");
	});

	it("names the provider-reported unsupported subtype", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "[unsupported] Message type is currently not supported.",
					meta: {
						mediaType: "unsupported",
						unsupported: {
							type: "video_note",
							code: 131051,
							details: "Message type is currently not supported.",
						},
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const placeholder = container.querySelector("[data-message-unsupported]");
		expect(placeholder?.textContent).toBe("Unsupported message: video note");
	});

	it("falls back to the generic unsupported placeholder when details are absent (BORD-414)", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "",
					meta: { mediaType: "unsupported" },
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const placeholder = container.querySelector("[data-message-unsupported]");
		expect(placeholder?.textContent).toBe("Unsupported message type");
	});

	it("renders long text in a dynamically growing, wrapping text bubble", () => {
		const longText = Array.from(
			{ length: 6 },
			() =>
				"This is a very long inbound customer message that should stay visible inside the bubble rather than being clipped or forced into a single horizontal line.",
		).join(" ");

		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({ body: longText })}
				isRunStart
				isRunEnd
			/>,
		);

		expect(screen.getByText(longText)).toBeTruthy();
		const bubble = container.querySelector("[data-message-bubble]");
		expect(bubble).toBeTruthy();
		expect(bubble?.className).toContain("max-w-[min(42rem,92%)]");
		expect(bubble?.className).toContain("w-fit");
		expect(bubble?.className).not.toContain("overflow-hidden");

		const body = container.querySelector("[data-message-body]");
		expect(body).toBeTruthy();
		expect(body?.className).toContain("whitespace-pre-wrap");
		expect(body?.className).toContain("break-words");
		expect(body?.className).toContain("[overflow-wrap:anywhere]");
	});
	it("shows authorLabel on inbound run-start bubbles", () => {
		renderWithIntl(
			<MessageBubble
				message={baseMessage({ direction: "inbound", authorLabel: "Alice" })}
				isRunStart
				isRunEnd
			/>,
		);
		expect(screen.getByText("Alice")).toBeTruthy();
	});
	it("shows authorLabel on outbound run-start bubbles for agent attribution", () => {
		renderWithIntl(
			<MessageBubble
				message={baseMessage({
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Bob (Agent)",
				})}
				isRunStart
				isRunEnd
			/>,
		);
		expect(screen.getByText("Bob (Agent)")).toBeTruthy();
	});
	it("marks persisted AI-authored outbound replies with a bot icon", () => {
		const aiMessage = baseMessage({
			direction: "outbound",
			deliveryStatus: "sent",
			authorLabel: "GB Agent",
			meta: { sourceDraftId: "draft-1", aiGenerated: true },
		});
		expect(isAiAuthoredMessage(aiMessage)).toBe(true);

		renderWithIntl(<MessageBubble message={aiMessage} isRunStart isRunEnd />);
		expect(screen.getByLabelText("AI-authored reply")).toBeTruthy();
		expect(screen.getByText("GB Agent")).toBeTruthy();
	});
	it("styles outbound bubbles with theme token utilities instead of app-only palette utilities", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					direction: "outbound",
					deliveryStatus: "queued",
					authorLabel: "Operator",
					body: "Fresh optimistic outbound message",
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const bubble = container.querySelector("[data-message-bubble]");
		expect(bubble).toBeTruthy();
		// Outbound bubbles use the OPAQUE emerald `success-surface` theme token so
		// the tiled chat background never shows through. It is always present in the
		// production bundle (theme tokens are not purged, unlike one-off
		// `emerald-100`).
		expect(bubble?.className).toContain("bg-success-surface");
		expect(bubble?.className).toContain("border-success/30");
		expect(bubble?.className).toContain("text-foreground");
		// Stay opaque: no opacity-modifier fill that lets the background bleed
		// through (regression guard for the translucent #1385 styling).
		expect(bubble?.className).not.toContain("bg-success/10");
		expect(bubble?.className).not.toContain("dark:bg-success/20");
		// Guard against regressing to a purge-prone one-off palette utility.
		expect(bubble?.className).not.toContain("bg-emerald-100");
		expect(screen.getByText("Fresh optimistic outbound message")).toBeTruthy();
	});
	it("does not show authorLabel on outbound mid-run bubbles", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Bob (Agent)",
				})}
				isRunStart={false}
				isRunEnd
			/>,
		);
		expect(within(container).queryByText("Bob (Agent)")).toBeNull();
	});
	it("renders image media and caption text together for inbound image messages", () => {
		renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "Opening day photo",
					media: {
						type: "image",
						url: "https://cdn.example.com/inbound-photo.jpg",
						caption: "Opening day photo",
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const image = screen.getByRole("img", { name: "Opening day photo" });
		expect(image.getAttribute("src")).toBe(
			"https://cdn.example.com/inbound-photo.jpg",
		);
		expect(screen.getByText("Opening day photo")).toBeTruthy();
	});

	it("renders outbound template quick-reply buttons below the image and body", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					direction: "outbound",
					deliveryStatus: "queued",
					sendMode: "template",
					templateName: "gbv_quote_recovery_options_b_img_v1",
					authorLabel: "Campaign",
					body: "Ciao Tonino, ti va se ci guardiamo?",
					media: {
						type: "image",
						url: "/api/inbox/messages/msg-1/template-header-image",
					},
					meta: {
						templateHeaderMediaId: "1497907428317696",
						templateButtons: [
							{ type: "QUICK_REPLY", text: "Sì, mandami opzioni" },
							{ type: "QUICK_REPLY", text: "Ho già fatto" },
							{ type: "QUICK_REPLY", text: "Non quest'anno" },
						],
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const image = screen.getByRole("img", { name: "Attached image" });
		expect(image.getAttribute("src")).toBe(
			"/api/inbox/messages/msg-1/template-header-image",
		);
		expect(
			screen.getByText("Ciao Tonino, ti va se ci guardiamo?"),
		).toBeTruthy();
		const buttons = container.querySelector("[data-message-template-buttons]");
		expect(buttons).toBeTruthy();
		expect(screen.getByText("Sì, mandami opzioni")).toBeTruthy();
		expect(screen.getByText("Ho già fatto")).toBeTruthy();
		expect(screen.getByText("Non quest'anno")).toBeTruthy();
	});

	it("parses WhatsApp formatting markers into segments with safe boundaries", () => {
		const segments = parseWhatsAppTextFormatting(
			"start *bold* _italic_ ~removed~ ```PNR123``` end",
		);
		expect(segments).toEqual([
			{ kind: "text", text: "start " },
			{ kind: "bold", text: "bold" },
			{ kind: "text", text: " " },
			{ kind: "italic", text: "italic" },
			{ kind: "text", text: " " },
			{ kind: "strike", text: "removed" },
			{ kind: "text", text: " " },
			{ kind: "code", text: "PNR123" },
			{ kind: "text", text: " end" },
		]);
		expect(parseWhatsAppTextFormatting("abc*def")).toEqual([
			{ kind: "text", text: "abc*def" },
		]);
		const malformed = parseWhatsAppTextFormatting("* leading space*");
		expect(malformed[0]?.kind).toBe("text");
		expect(parseWhatsAppTextFormatting("literal <b>tag</b>")).toEqual([
			{ kind: "text", text: "literal <b>tag</b>" },
		]);
	});

	it("renders WhatsApp text formatting for inbound and outbound body text", () => {
		const inboundBody =
			"Hello *bold* _italic_ ~removed~ ```PNR123``` <b>literal</b>";
		const inbound = renderWithIntl(
			<MessageBubble
				message={baseMessage({ body: inboundBody })}
				isRunStart
				isRunEnd
			/>,
		);

		const inboundBubble = inbound.container.querySelector(
			"[data-message-body]",
		);
		expect(inboundBubble?.querySelector("strong")?.textContent).toBe("bold");
		expect(inboundBubble?.querySelector("em")?.textContent).toBe("italic");
		expect(inboundBubble?.querySelector("del")?.textContent).toBe("removed");
		expect(inboundBubble?.querySelector("code")?.textContent).toBe("PNR123");
		expect(inboundBubble?.querySelector("b")).toBeNull();
		expect(inboundBubble?.textContent).toContain("<b>literal</b>");
		cleanup();

		const outbound = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Operator",
					body: "Outbound *confirmed* text",
				})}
				isRunStart
				isRunEnd
			/>,
		);
		const outboundBubble = outbound.container.querySelector(
			"[data-message-body]",
		);
		expect(outboundBubble?.querySelector("strong")?.textContent).toBe(
			"confirmed",
		);
	});

	it("renders clickable links inside the message body with safe rel", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "Check https://gbviaggi.it/sicilia for details",
				})}
				isRunStart
				isRunEnd
			/>,
		);
		const body = container.querySelector("[data-message-body]");
		const anchor = body?.querySelector("a");
		expect(anchor?.getAttribute("href")).toBe("https://gbviaggi.it/sicilia");
		expect(anchor?.getAttribute("target")).toBe("_blank");
		expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
		expect(body?.textContent).toContain(
			"Check https://gbviaggi.it/sicilia for details",
		);
	});

	it("linkifies URLs inside a bold segment but not inside a code segment", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "*https://gbviaggi.it* and ```https://nolink.example``` end",
				})}
				isRunStart
				isRunEnd
			/>,
		);
		const body = container.querySelector("[data-message-body]");
		// Bold segment URL → clickable anchor nested in <strong>.
		const boldAnchor = body?.querySelector("strong a");
		expect(boldAnchor?.getAttribute("href")).toBe("https://gbviaggi.it");
		// Code segment URL stays verbatim text — no anchor inside <code>.
		expect(body?.querySelector("code a")).toBeNull();
		expect(body?.querySelector("code")?.textContent).toBe(
			"https://nolink.example",
		);
	});

	it("opens the message action menu, shows a reaction emoji menu, and sends the selected emoji", async () => {
		const actions: string[] = [];
		renderWithIntl(
			<MessageBubble
				message={baseMessage({
					id: "msg-actions",
					body: "Copy me",
					providerMessageId: "wamid.customer.1",
				})}
				isRunStart
				isRunEnd
				onReply={() => actions.push("reply")}
				onCopy={() => actions.push("copy")}
				onReact={(_message, emoji) => actions.push(`react:${emoji}`)}
				onForward={() => actions.push("forward")}
				onSoftDelete={() => actions.push("delete")}
			/>,
		);

		const trigger = screen.getByRole("button", { name: "Message actions" });
		fireEvent.pointerDown(trigger);
		fireEvent.click(await screen.findByRole("menuitem", { name: "Copy" }));
		expect(actions).toContain("copy");

		fireEvent.pointerDown(trigger);
		fireEvent.click(await screen.findByRole("menuitem", { name: "Forward" }));
		expect(actions).toContain("forward");

		fireEvent.pointerDown(trigger);
		fireEvent.click(
			await screen.findByRole("menuitem", { name: "Delete for me" }),
		);
		expect(actions).toContain("delete");

		fireEvent.pointerDown(trigger);
		fireEvent.click(await screen.findByRole("menuitem", { name: "React" }));
		expect(actions).not.toContain("react:👍");
		expect(screen.getByTestId("reaction-emoji-menu")).toBeTruthy();
		fireEvent.click(await screen.findByRole("menuitem", { name: "React ❤️" }));
		expect(actions).toContain("react:❤️");
	});
	it("renders soft-deleted messages as local placeholders", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "Hidden text",
					meta: { deletedAt: "2026-04-28T10:05:00.000Z" },
				})}
				isRunStart
				isRunEnd
			/>,
		);

		expect(screen.getByText("Message deleted"));
		expect(screen.queryByText("Hidden text")).toBeNull();
		expect(container.querySelector("[data-message-deleted]")).toBeTruthy();
	});

	it("renders an inbound interactive button reply as a structured reply chip", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "Yes, confirm",
					meta: {
						replyKind: "interactive_button",
						interactiveReplyId: "confirm_yes",
						interactiveReplyTitle: "Yes, confirm",
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const reply = container.querySelector("[data-message-interactive-reply]");
		expect(reply).toBeTruthy();
		expect(screen.getByText("Button reply")).toBeTruthy();
		expect(screen.getByText("Yes, confirm")).toBeTruthy();
		expect(screen.getByText("confirm_yes")).toBeTruthy();
		// The button title is rendered by the structured chip, not duplicated as a
		// separate plain body line below the card.
		expect(container.querySelector("[data-message-body]")).toBeNull();
	});

	it("renders an inbound interactive list reply with row description", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "Family package",
					meta: {
						replyKind: "interactive_list",
						interactiveReplyId: "pkg_family",
						interactiveReplyTitle: "Family package",
						interactiveReplyDescription: "2 adults + children, seaside resorts",
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const reply = container.querySelector("[data-message-interactive-reply]");
		expect(reply).toBeTruthy();
		expect(screen.getByText("List reply")).toBeTruthy();
		expect(screen.getByText("Family package")).toBeTruthy();
		expect(
			screen.getByText("2 adults + children, seaside resorts"),
		).toBeTruthy();
		expect(screen.getByText("pkg_family")).toBeTruthy();
		expect(container.querySelector("[data-message-body]")).toBeNull();
	});

	it("renders a structured Flow response bubble for completed WhatsApp Flow replies", () => {
		renderWithIntl(
			<FlowResponseBubble
				message={baseMessage({
					body: "Sent",
					meta: {
						replyKind: "interactive_flow",
						flowResponseRedacted: {
							party: "2 adulti e 1 bimbo di 7 anni",
							dates: "12-19 luglio",
							destinations: ["Puglia", "Basilicata"],
							preferences: {
								meal_plan: "All inclusive",
								budget: "1000 euro",
							},
							flow_token: "hidden-token",
						},
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		expect(screen.getByText("Flow Response")).toBeTruthy();
		expect(screen.getAllByText("Domanda")).toHaveLength(4);
		expect(screen.getAllByText("Risposta")).toHaveLength(4);
		expect(
			screen.getByText("In quanti siete? Età bambini/ragazzi?"),
		).toBeTruthy();
		expect(screen.getByText("2 adulti e 1 bimbo di 7 anni")).toBeTruthy();
		expect(screen.getByText("Quando vorrebbe partire?")).toBeTruthy();
		expect(screen.getByText("12-19 luglio")).toBeTruthy();
		expect(screen.getByText("Dove vorrebbe andare?")).toBeTruthy();
		expect(screen.getByText("Puglia, Basilicata")).toBeTruthy();
		expect(screen.getByText("Preferenze importanti")).toBeTruthy();
		expect(
			screen.getByText(
				"Che trattamento preferisce?: All inclusive · Budget indicativo: 1000 euro",
			),
		).toBeTruthy();
		expect(screen.queryByText("hidden-token")).toBeNull();
	});
});

describe("MessageBubble — reactions & quoted replies", () => {
	it("renders an emoji reaction badge on the target bubble", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				{...baseMessageBubbleProps({
					message: baseMessage({ body: "Thanks!" }),
					reactions: [
						{
							emoji: "👍",
							direction: "inbound",
							createdAt: "2026-04-26T12:01:00Z",
						},
					],
				})}
			/>,
		);
		const badge = container.querySelector("[data-message-reactions]");
		expect(badge?.textContent).toContain("👍");
	});

	it("renders a quoted-reply preview above the body", () => {
		renderWithIntl(
			<MessageBubble
				{...baseMessageBubbleProps({
					message: baseMessage({
						body: "My answer",
						meta: { quotedProviderMessageId: "wamid.q" },
					}),
					quotedPreview: {
						authorLabel: "Operator",
						body: "Original question",
						direction: "outbound",
					},
				})}
			/>,
		);
		expect(screen.getByText("Operator")).toBeTruthy();
		expect(screen.getByText("Original question")).toBeTruthy();
	});

	it("renders a generic affordance when the quoted target is out of window", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				{...baseMessageBubbleProps({
					message: baseMessage({
						body: "My answer",
						meta: { quotedProviderMessageId: "wamid.gone" },
					}),
					quotedPreview: null,
				})}
			/>,
		);
		expect(container.querySelector("[data-message-quote]")).toBeTruthy();
		expect(screen.getByText("Replying to a message")).toBeTruthy();
	});

	it("renders an orphan reaction as a compact chip, not a [reaction] bubble", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				{...baseMessageBubbleProps({
					message: baseMessage({
						body: "[reaction] 👍",
						meta: {
							reactionTargetProviderMessageId: "wamid.missing",
							reactionEmoji: "👍",
						},
					}),
				})}
			/>,
		);
		expect(
			container.querySelector("[data-message-reaction-orphan]"),
		).toBeTruthy();
		expect(screen.queryByText("[reaction] 👍")).toBeNull();
		expect(screen.getByText("Reacted to a message")).toBeTruthy();
	});

	it("memo comparator returns false when reactions or quotedPreview change", () => {
		const prev = baseMessageBubbleProps();
		expect(
			areMessageBubblePropsEqual(
				prev,
				baseMessageBubbleProps({
					reactions: [
						{
							emoji: "👍",
							direction: "inbound",
							createdAt: "2026-04-26T12:01:00Z",
						},
					],
				}),
			),
		).toBe(false);
		expect(
			areMessageBubblePropsEqual(
				prev,
				baseMessageBubbleProps({
					quotedPreview: {
						authorLabel: "Operator",
						body: "Q",
						direction: "outbound",
					},
				}),
			),
		).toBe(false);
	});
});
