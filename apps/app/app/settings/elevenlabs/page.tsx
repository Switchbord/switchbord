import { redirect } from "next/navigation";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export default async function SettingsElevenlabsAliasPage() {
	await requireAiProviderConfigAccess();

	redirect("/settings/integrations/ai/elevenlabs" as never);
}
