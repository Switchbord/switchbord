import type { Message } from "@repo/domain";
import { cleanup, render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import de from "../../messages/de.json";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import fr from "../../messages/fr.json";
import itMessages from "../../messages/it.json";
import pt from "../../messages/pt.json";
import zh from "../../messages/zh.json";
import { MessageBubble } from "./message-bubble";

const locales = {
	de,
	en,
	es,
	fr,
	it: itMessages,
	pt,
	zh,
} as const;

const renderWithLocale = (locale: keyof typeof locales, children: ReactNode) =>
	render(
		<NextIntlClientProvider locale={locale} messages={locales[locale]}>
			{children}
		</NextIntlClientProvider>,
	);

const baseMessage = (overrides: Partial<Message> = {}): Message => ({
	id: "msg-1",
	direction: "outbound",
	deliveryStatus: "sent",
	authorLabel: "Operator",
	body: "Hello",
	createdAt: "2026-06-01T12:00:00Z",
	...overrides,
});

describe("MessageBubble i18n smoke", () => {
	it("renders status/action/reaction/quote labels in every configured locale", () => {
		for (const locale of Object.keys(locales) as Array<keyof typeof locales>) {
			const { container } = renderWithLocale(
				locale,
				<MessageBubble
					message={baseMessage({
						deliveryStatus: "read",
						meta: { quotedProviderMessageId: "wamid.original" },
					})}
					isRunStart
					isRunEnd
					onReply={() => undefined}
					onCopy={() => undefined}
					onReact={() => undefined}
					onForward={() => undefined}
					onSoftDelete={() => undefined}
					reactions={[
						{
							direction: "inbound",
							emoji: "👍",
							createdAt: "2026-06-01T12:01:00Z",
						},
					]}
					quotedPreview={null}
				/>,
			);

			const view = within(container);
			expect(view.getByText("Hello")).toBeTruthy();
			expect(view.getByText("👍")).toBeTruthy();
			view.getByText(locales[locale].inbox.messageBubble.replyingToAMessage);
			cleanup();
		}
	});
});
