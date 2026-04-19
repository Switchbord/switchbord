import { redirect } from "next/navigation";

export default function SettingsAiProvidersPage() {
	redirect("/settings/integrations/ai" as never);
}
