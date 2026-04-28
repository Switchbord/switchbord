import { redirect } from "next/navigation";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
export default async function SettingsChannelPage() {
	await requireChannelConfigAccess();

	redirect("/settings/integrations/channels/whatsapp" as never);
}
