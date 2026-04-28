import { redirect } from "next/navigation";
import { requireOperationsAccess } from "@/lib/settings-auth";
export default async function SettingsUsagePage() {
	await requireOperationsAccess();

	redirect("/operations/usage" as never);
}
