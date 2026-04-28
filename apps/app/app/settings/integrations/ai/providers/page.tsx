import { LlmProvidersPanel } from "@/components/llm-providers-panel";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export default async function SettingsAiProvidersPage() {
	await requireAiProviderConfigAccess();

	return <LlmProvidersPanel />;
}
