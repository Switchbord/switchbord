import { GroqPanel } from "@/components/groq-panel";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export default async function SettingsGroqPage() {
	await requireAiProviderConfigAccess();
	return <GroqPanel />;
}
