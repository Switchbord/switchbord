import { redirect } from "next/navigation";

export default function SettingsElevenlabsAliasPage() {
	redirect("/settings/integrations/ai/elevenlabs" as never);
}
