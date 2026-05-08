import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SttSettingsPanel } from "./stt-settings-panel";

const jsonResponse = (body: unknown) =>
	new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});

describe("SttSettingsPanel", () => {
	it("renders provider-driven STT controls and the backfill action", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				jsonResponse({
					config: {
						enabled: true,
						stt_provider: "openai",
						stt_model: "gpt-4o-mini-transcribe",
						default_locale: "it",
						post_processing_enabled: true,
						post_processing_provider: "openrouter",
						post_processing_model: "~google/gemini-flash-latest",
						post_processing_reasoning: "balanced",
						system_prompt: "Correct transcript punctuation only.",
					},
				}),
			),
		);

		render(<SttSettingsPanel />);

		const card = await screen.findByTestId("stt-settings-card");
		expect(within(card).getByText("Speech-to-Text")).toBeTruthy();
		expect(within(card).getByText("Active")).toBeTruthy();
		expect(within(card).getByText("Transcription")).toBeTruthy();
		expect(within(card).getByText("Stage 2")).toBeTruthy();
		expect(within(card).getByText("Backfill")).toBeTruthy();
		expect(within(card).getByLabelText("Provider").textContent).toContain(
			"OpenAI",
		);
		expect(within(card).getByLabelText("STT model").textContent).toContain(
			"GPT-4o Mini Transcribe",
		);
		expect(within(card).getAllByText("Italian (it)").length).toBeGreaterThan(0);
	});

	it("renders without crashing when post_processing_provider is null (BORD-629)", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				jsonResponse({
					config: {
						enabled: true,
						stt_provider: "openai",
						stt_model: "gpt-4o-mini-transcribe",
						default_locale: "en",
						post_processing_enabled: false,
						post_processing_provider: null,
						post_processing_model: null,
						post_processing_reasoning: null,
						system_prompt: null,
					},
				}),
			),
		);

		// This must not throw "A <Select.Item /> must have a value prop that is not an empty string"
		render(<SttSettingsPanel />);

		const card = await screen.findByTestId("stt-settings-card");
		expect(within(card).getByText("Speech-to-Text")).toBeTruthy();
	});
});
