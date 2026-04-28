import { LlmProvidersPanel } from "@/components/llm-providers-panel";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export default async function SettingsAiOpenaiPage() {
	await requireAiProviderConfigAccess();

	return <LlmProvidersPanel />;
}
