import { redirect } from "next/navigation";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export default async function SettingsAiPage() {
	// BORD-340: unified LLM providers landing page.
	redirect("/settings/integrations/ai/providers" as never);
}
