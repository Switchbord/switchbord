import { redirect } from "next/navigation";
export default function SettingsDevelopersPage() {
	redirect("/settings/integrations/developers" as never);
}
