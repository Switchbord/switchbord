import { redirect } from "next/navigation";

export default function SettingsAiPage() {
	// BORD-340: unified LLM providers landing page.
	redirect("/settings/integrations/ai/providers" as never);
}
