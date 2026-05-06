import { redirect } from "next/navigation";

export default function SettingsGroqPage() {
	redirect("/settings/integrations/ai/providers#speech-to-text");
}
