import { redirect } from "next/navigation";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export default async function SettingsAiProvidersPage() {
	await requireAiProviderConfigAccess();

	redirect("/settings/integrations/ai" as never);
}
