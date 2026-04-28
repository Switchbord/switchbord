import { redirect } from "next/navigation";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export default async function SettingsIntegrationsPage() {
	await requireChannelConfigAccess();

	redirect("/settings/integrations/channels" as never);
}
