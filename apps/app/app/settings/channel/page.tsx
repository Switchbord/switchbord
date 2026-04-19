import { redirect } from "next/navigation";
export default function SettingsChannelPage() {
	redirect("/settings/integrations/channels/whatsapp" as never);
}
