import { SettingsChannelSection } from "@/components/settings-channel";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export default async function SettingsChannelPage() {
	await requireChannelConfigAccess();

	return <SettingsChannelSection />;
}
