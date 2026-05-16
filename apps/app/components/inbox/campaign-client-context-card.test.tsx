import type { ConversationClientContext } from "@repo/domain";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import messagesIt from "../../messages/it.json";
import { CampaignClientContextCard } from "./campaign-client-context-card";

const renderWithIntl = (children: ReactNode, locale = "it") =>
	render(
		<NextIntlClientProvider
			locale={locale}
			messages={messagesIt}
			timeZone="Europe/Rome"
		>
			{children}
		</NextIntlClientProvider>,
	);

const buildContext = (
	overrides: Partial<ConversationClientContext> = {},
): ConversationClientContext => ({
	campaignId: "campaign-1",
	campaignRecipientId: "recipient-1",
	contactId: "contact-1",
	provider: "travio",
	practices: [
		{
			travioPraticaId: "1066600",
			travioUrl: "https://new.travio.it/pratiche/detail/1066600",
		},
		{
			travioPraticaId: "1066500",
			travioUrl: "https://new.travio.it/pratiche/detail/1066500",
		},
	],
	source: "identity_resolution",
	snapshotAt: "2026-05-16T09:00:00.000Z",
	...overrides,
});

afterEach(() => cleanup());

describe("CampaignClientContextCard", () => {
	it("renders only sanitized Travio practice links", () => {
		renderWithIntl(<CampaignClientContextCard context={buildContext()} />);

		expect(screen.getByText("Pratiche Travio")).toBeDefined();
		const link = screen.getByRole("link", { name: /Pratica 1066600/i });
		expect(link.getAttribute("href")).toBe(
			"https://new.travio.it/pratiche/detail/1066600",
		);
		expect(link.getAttribute("rel")).toBe("noopener noreferrer");
		expect(
			screen.getByRole("link", { name: /Pratica 1066500/i }),
		).toBeDefined();
	});

	it("rejects non-Travio and decorated operator links at render time", () => {
		renderWithIntl(
			<CampaignClientContextCard
				context={buildContext({
					practices: [
						{
							travioPraticaId: "1066600",
							travioUrl: "https://evil.example/pratiche/detail/1066600",
						},
						{
							travioPraticaId: "1066601",
							travioUrl:
								"https://new.travio.it/pratiche/detail/1066601?redirect=https://evil",
						},
					],
				})}
			/>,
		);

		expect(screen.queryByRole("link", { name: /Pratica/i })).toBeNull();
	});

	it("renders nothing when no safe practices are available", () => {
		const { container } = renderWithIntl(
			<CampaignClientContextCard
				context={buildContext({
					practices: [
						{
							travioPraticaId: "abc",
							travioUrl: "javascript:alert(1)",
						},
					],
				})}
			/>,
		);
		expect(container.textContent).toBe("");
	});

	it("hides snapshot footer date when snapshotAt is epoch-equivalent", () => {
		renderWithIntl(
			<CampaignClientContextCard
				context={buildContext({ snapshotAt: "1970-01-01T00:00:00.000Z" })}
			/>,
		);
		expect(screen.queryByText(/snapshot/i)).toBeNull();
		expect(screen.getByText("Fonte identity resolution")).toBeDefined();
	});
});
