import type { ConversationAttributionSummary } from "@repo/domain";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
	enrichmentStatus:
		overrides.sourceType === "post" ? "unavailable" : "enriched",
	enrichmentAttemptedAt: "2026-05-11T19:10:00.000Z",
	enrichmentError: null,
	metaAdId: "120244827755120050",
	metaAdName:
		overrides.sourceType === "post" ? null : "puglia_misti_interazioni",
	metaAdsetId: "120244551790030050",
	metaAdsetName: "villaggi whatsapp nuovo numero",
	metaCampaignId: "120243692014060050",
	metaCampaignName:
		overrides.sourceType === "post"
			? null
			: "GB Viaggi Contatti whatsapp aprile 2026",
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

	it("shows 'in coda' badge while ad enrichment is pending", () => {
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

	it("renders Meta post referrals with a source label and no enrichment refresh button", () => {
		cleanup();
		render(
			<CtwaAttributionCard
				attribution={buildAttribution({
					sourceType: "post",
					sourceId: "1395529439267406",
					sourceUrl: "https://fb.me/1Yz1XV030z",
					headline: "Richiedi informazioni",
					enrichmentStatus: "unavailable",
					metaCampaignName: null,
					metaAdName: null,
					adBodyPreview: null,
				})}
				conversationId="conv-1"
			/>,
		);

		expect(screen.getByText("Post Meta")).toBeDefined();
		expect(screen.getByText("Richiedi informazioni")).toBeDefined();
		expect(screen.getByText("organico/post")).toBeDefined();
		expect(screen.queryByText("Aggiorna da Meta")).toBeNull();
		expect(screen.getByText("Apri link post")).toBeDefined();
	});

	it("renders status-only Meta referral conversions with an orange operator note", () => {
		cleanup();
		render(
			<CtwaAttributionCard
				attribution={buildAttribution({
					sourceType: "referral_conversion",
					sourceId: "b49200333d0281faa1379a058645a0a3",
					sourceUrl: undefined,
					headline: "Meta referral conversion",
					enrichmentStatus: "unavailable",
					metaCampaignName: null,
					metaAdName: null,
					adBodyPreview: null,
				})}
				conversationId="conv-1"
			/>,
		);

		expect(screen.getByText("Referral Meta")).toBeDefined();
		expect(screen.getByText("Meta referral conversion")).toBeDefined();
		expect(screen.getByText("tracciato da stato")).toBeDefined();
		expect(
			screen.getByText(/no ad\/form content was available/i),
		).toBeDefined();
		expect(screen.queryByText("Aggiorna da Meta")).toBeNull();
	});

	it("renders generic Meta entry-point prompts without suggesting ad enrichment", () => {
		cleanup();
		render(
			<CtwaAttributionCard
				attribution={buildAttribution({
					sourceType: "entrypoint_prompt",
					sourceId: "standard-quote-consultant-prompt",
					sourceUrl: undefined,
					headline: "Messaggio precompilato Meta",
					enrichmentStatus: "unavailable",
					metaCampaignName: null,
					metaAdName: null,
					adBodyPreview:
						"Richiedi un preventivo o parla con un consulente di viaggi.",
				})}
				conversationId="conv-1"
			/>,
		);

		expect(screen.getByText("Punto ingresso Meta")).toBeDefined();
		expect(screen.getByText("Messaggio precompilato Meta")).toBeDefined();
		expect(screen.getByText("messaggio precompilato")).toBeDefined();
		expect(screen.queryByText("Aggiorna da Meta")).toBeNull();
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

	it("shows source type and source URL details when expanded", () => {
		cleanup();
		const { container } = render(
			<CtwaAttributionCard
				attribution={buildAttribution({
					sourceType: "post",
					sourceId: "1395529439267406",
					sourceUrl: "https://fb.me/1Yz1XV030z",
					headline: "Richiedi informazioni",
					enrichmentStatus: "unavailable",
					metaCampaignName: null,
					metaAdName: null,
					adBodyPreview: null,
				})}
				conversationId="conv-1"
			/>,
		);
		const detailsButton = Array.from(container.querySelectorAll("button")).find(
			(b) => /Mostra dettagli/.test(b.textContent ?? ""),
		);
		expect(detailsButton).toBeDefined();
		fireEvent.click(detailsButton as HTMLElement);
		expect(screen.getByText("Tipo sorgente")).toBeDefined();
		expect(screen.getByText("post")).toBeDefined();
		expect(screen.getByText("https://fb.me/1Yz1XV030z")).toBeDefined();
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
