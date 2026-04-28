import { redirect } from "next/navigation";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { defaultSettingsRouteForRole } from "@/lib/settings-redirects";

export default async function SettingsPage() {
	const { role } = await requireSettingsAccess();
	redirect(defaultSettingsRouteForRole(role) as never);
}
