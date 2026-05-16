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
	travioPraticaId: "1066600",
	resortName: "Futura Club Itaca Nausicaa",
	...(overrides.travioUrl === undefined
		? { travioUrl: "https://new.travio.it/pratiche/detail/1066600" }
		: {}),
	targetStartDate: "2026-07-12",
	targetEndDate: "2026-07-19",
	grossPriceCents: 428000,
	currency: "EUR",
	family: {
		adults: 2,
		childrenCount: 2,
		childrenAges: [7, 11],
	},
	lastReservations: [
		{
			travioPraticaId: "1066500",
			travioUrl: "https://new.travio.it/pratiche/detail/1066500",
			resortName: "Futura Club Baia",
			startDate: "2025-07-10",
			endDate: "2025-07-17",
			grossPriceCents: 390000,
			currency: "EUR",
		},
	],
	source: "csv_import",
	sourceImportId: "import-1",
	snapshotAt: "2026-05-16T09:00:00.000Z",
	...overrides,
});

afterEach(() => cleanup());

describe("CampaignClientContextCard", () => {
	it("renders the campaign Travio context with a safe operator link", () => {
		renderWithIntl(<CampaignClientContextCard context={buildContext()} />);

		expect(screen.getByText("Contesto campagna")).toBeDefined();
		expect(screen.getByText("Futura Club Itaca Nausicaa")).toBeDefined();
		expect(screen.getByText(/12 lug 2026.*19 lug 2026/)).toBeDefined();
		expect(screen.getByText(/4280,00\s*€/)).toBeDefined();
		expect(screen.getByText("2 adulti · 2 bambini: 7, 11 anni")).toBeDefined();
		const link = screen.getByRole("link", { name: /Apri pratica 1066600/i });
		expect(link.getAttribute("href")).toBe(
			"https://new.travio.it/pratiche/detail/1066600",
		);
		expect(link.getAttribute("rel")).toBe("noopener noreferrer");
		expect(screen.getByText("Futura Club Baia")).toBeDefined();
	});

	it("rejects non-Travio operator links at render time", () => {
		renderWithIntl(
			<CampaignClientContextCard
				context={buildContext({
					travioUrl: "https://evil.example/pratiche/detail/1066600",
				})}
			/>,
		);

		expect(screen.queryByRole("link", { name: /Apri pratica/i })).toBeNull();
		expect(screen.getByText("Pratica 1066600")).toBeDefined();
	});

	it("rejects Travio URLs with embedded credentials, query, or hash", () => {
		for (const hostile of [
			"https://user:pass@new.travio.it/pratiche/detail/1066600",
			"https://new.travio.it/pratiche/detail/1066600?redirect=https://evil",
			"https://new.travio.it/pratiche/detail/1066600#javascript:alert(1)",
			"https://new.travio.it/pratiche/detail/abc",
			"https://new.travio.it.evil.example/pratiche/detail/1066600",
			"javascript:alert(1)",
		]) {
			cleanup();
			renderWithIntl(
				<CampaignClientContextCard
					context={buildContext({ travioUrl: hostile })}
				/>,
			);
			expect(screen.queryByRole("link", { name: /Apri pratica/i })).toBeNull();
		}
	});

	it("falls back to plain pratica id when no URL is provided", () => {
		renderWithIntl(
			<CampaignClientContextCard context={buildContext({ travioUrl: null })} />,
		);
		expect(screen.queryByRole("link", { name: /Apri pratica/i })).toBeNull();
		expect(screen.getByText("Pratica 1066600")).toBeDefined();
	});

	it("hides snapshot footer when snapshotAt is missing or epoch-equivalent", () => {
		renderWithIntl(
			<CampaignClientContextCard
				context={buildContext({ snapshotAt: "1970-01-01T00:00:00.000Z" })}
			/>,
		);
		expect(screen.queryByText(/snapshot/i)).toBeNull();
		// Source line still rendered.
		expect(screen.getByText(/Fonte csv_import/)).toBeDefined();
	});

	it("hides money when currency is malformed", () => {
		renderWithIntl(
			<CampaignClientContextCard context={buildContext({ currency: "€" })} />,
		);
		expect(screen.queryByText("Prezzo lordo quotato")).toBeNull();
	});

	it("renders only adults when children data is absent", () => {
		renderWithIntl(
			<CampaignClientContextCard
				context={buildContext({
					family: { adults: 1, childrenCount: 0, childrenAges: [] },
				})}
			/>,
		);
		expect(screen.getByText("1 adulto")).toBeDefined();
	});

	it("renders pluralized child label without explicit ages", () => {
		renderWithIntl(
			<CampaignClientContextCard
				context={buildContext({
					family: { adults: 2, childrenCount: 1, childrenAges: [] },
				})}
			/>,
		);
		expect(screen.getByText("2 adulti · 1 bambino")).toBeDefined();
	});
});
