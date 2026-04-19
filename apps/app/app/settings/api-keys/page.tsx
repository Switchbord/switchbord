import { redirect } from "next/navigation";
export default function SettingsApiKeysPage() {
	redirect("/settings/integrations/api-keys" as never);
}
