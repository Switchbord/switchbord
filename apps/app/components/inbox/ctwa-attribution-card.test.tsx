import type { ConversationAttributionSummary } from "@repo/domain";
import { fireEvent, render, screen } from "@testing-library/react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { CtwaAttributionCard } from "./ctwa-attribution-card";

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}

beforeAll(() => {
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

const fetchMock = vi.fn();
beforeEach(() => {
	fetchMock.mockReset();
	vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

const buildAttribution = (
	overrides: Partial<ConversationAttributionSummary> = {},
): ConversationAttributionSummary => ({
	provider: "meta_whatsapp_cloud",
	sourceType: "ad",
	sourceId: "120244827755120050",
	sourceUrl: "https://fb.me/example",
	headline: "api.whatsapp.com",
	mediaType: "image",
	firstSeenAt: "2026-05-11T19:06:21.000Z",
	adBodyPreview: "Promo body preview",
	imageUrl: null,
	enrichmentStatus: "enriched",
	enrichmentAttemptedAt: "2026-05-11T19:10:00.000Z",
	enrichmentError: null,
	metaAdId: "120244827755120050",
	metaAdName: "puglia_misti_interazioni",
	metaAdsetId: "120244551790030050",
	metaAdsetName: "villaggi whatsapp nuovo numero",
	metaCampaignId: "120243692014060050",
	metaCampaignName: "GB Viaggi Contatti whatsapp aprile 2026",
	creativeId: "824309757420775",
	creativeName: "creative name",
	utmSource: null,
	utmMedium: null,
	utmCampaign: null,
	utmContent: null,
	utmTerm: null,
	fbclid: null,
	welcomeMessageText: "Ciao! Dicci come possiamo aiutarti.",
	...overrides,
});

describe("CtwaAttributionCard", () => {
	it("renders campaign + ad summary when enriched", () => {
		render(
			<CtwaAttributionCard
				attribution={buildAttribution()}
				conversationId="conv-1"
			/>,
		);
		expect(screen.getByText(/Annuncio Meta/)).toBeDefined();
		expect(
			screen.getByText("GB Viaggi Contatti whatsapp aprile 2026"),
		).toBeDefined();
		expect(screen.getByText("Promo body preview")).toBeDefined();
		expect(screen.getByText("arricchito")).toBeDefined();
	});

	it("shows 'in coda' badge while enrichment is pending", () => {
		render(
			<CtwaAttributionCard
				attribution={buildAttribution({
					enrichmentStatus: "pending",
					metaCampaignName: null,
					metaAdName: null,
				})}
				conversationId="conv-1"
			/>,
		);
		expect(screen.getByText("in coda")).toBeDefined();
	});

	it("expands to show campaign/adset/ad/creative breakdown", () => {
		const { container } = render(
			<CtwaAttributionCard
				attribution={buildAttribution()}
				conversationId="conv-1"
			/>,
		);
		const buttons = container.querySelectorAll("button");
		const detailsButton = Array.from(buttons).find((b) =>
			/Mostra dettagli/.test(b.textContent ?? ""),
		);
		expect(detailsButton).toBeDefined();
		fireEvent.click(detailsButton as HTMLElement);
		expect(screen.getByText("villaggi whatsapp nuovo numero")).toBeDefined();
		expect(screen.getByText("puglia_misti_interazioni")).toBeDefined();
		expect(screen.getByText("creative name")).toBeDefined();
	});

	it("calls the refresh endpoint when the operator clicks the refresh button", async () => {
		fetchMock.mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ enrichmentStatus: "enriched" }),
		});
		const { container } = render(
			<CtwaAttributionCard
				attribution={buildAttribution()}
				conversationId="conv-1"
			/>,
		);
		const buttons = container.querySelectorAll("button");
		const refreshButton = Array.from(buttons).find((b) =>
			/Aggiorna da Meta/.test(b.textContent ?? ""),
		);
		expect(refreshButton).toBeDefined();
		fireEvent.click(refreshButton as HTMLElement);
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/conversations/conv-1/attribution/refresh",
			{ method: "POST" },
		);
	});
});
