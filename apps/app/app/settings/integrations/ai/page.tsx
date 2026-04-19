import { redirect } from "next/navigation";

export default function SettingsAiPage() {
	redirect("/settings/integrations/ai/openai" as never);
}
