import { redirect } from "next/navigation";

export default function SettingsIntegrationsPage() {
	redirect("/settings/integrations/channels" as never);
}
