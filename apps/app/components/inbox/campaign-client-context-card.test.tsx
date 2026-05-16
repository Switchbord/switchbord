import type { ConversationClientContext } from "@repo/domain";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CampaignClientContextCard } from "./campaign-client-context-card";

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
		render(<CampaignClientContextCard context={buildContext()} />);

		expect(screen.getByText("Contesto campagna")).toBeDefined();
		expect(screen.getByText("Futura Club Itaca Nausicaa")).toBeDefined();
		expect(screen.getByText("12 lug 2026 - 19 lug 2026")).toBeDefined();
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
		render(
			<CampaignClientContextCard
				context={buildContext({
					travioUrl: "https://evil.example/pratiche/detail/1066600",
				})}
			/>,
		);

		expect(screen.queryByRole("link", { name: /Apri pratica/i })).toBeNull();
		expect(screen.getByText("Pratica 1066600")).toBeDefined();
	});
});
