import { redirect } from "next/navigation";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";
export default async function SettingsDevelopersPage() {
	await requireDeveloperConfigAccess();

	redirect("/settings/integrations/developers" as never);
}
