import { redirect } from "next/navigation";
import { requireApiKeysAccess } from "@/lib/settings-auth";
export default async function SettingsApiKeysPage() {
	await requireApiKeysAccess();

	redirect("/settings/integrations/api-keys" as never);
}
