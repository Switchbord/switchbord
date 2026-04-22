import { LlmProvidersPanel } from "@/components/llm-providers-panel";

/**
 * BORD-340: Umbrella LLM providers settings page.
 *
 * The dedicated per-provider routes (openai, anthropic, openrouter) still
 * exist for direct deep links, but they all render the same
 * LlmProvidersPanel so operators can see the state of every provider at
 * once. This generic `/providers` URL matches the naming the task spec
 * introduced and is the target of the settings-layout nav entry.
 */
export default function SettingsAiProvidersPage() {
	return <LlmProvidersPanel />;
}
