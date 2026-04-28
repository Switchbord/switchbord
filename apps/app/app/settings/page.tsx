import { redirect } from "next/navigation";
import { defaultSettingsRouteForRole } from "@/lib/settings-redirects";
import { requireSettingsAccess } from "@/lib/settings-auth";

export default async function SettingsPage() {
	const { role } = await requireSettingsAccess();
	redirect(defaultSettingsRouteForRole(role) as never);
}
