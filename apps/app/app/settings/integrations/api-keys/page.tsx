import { ApiKeyManagementPanel } from "@/components/api-key-management-panel";
import { requireApiKeysAccess } from "@/lib/settings-auth";

export default async function SettingsApiKeysPage() {
	await requireApiKeysAccess();

	return <ApiKeyManagementPanel />;
}
