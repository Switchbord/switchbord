import { SettingsDevelopersSection } from "@/components/settings-developers";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export default async function SettingsDevelopersPage() {
	await requireDeveloperConfigAccess();

	return <SettingsDevelopersSection />;
}
