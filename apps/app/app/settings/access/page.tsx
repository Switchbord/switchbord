import { redirect } from "next/navigation";
import { MembersPanel } from "@/components/members-panel";
import { requireAccessManagementAccess } from "@/lib/settings-auth";

export default async function SettingsAccessPage() {
	try {
		await requireAccessManagementAccess();
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			redirect("/sign-in" as never);
		}
		if (error instanceof Error && error.message === "forbidden") {
			redirect("/settings/general" as never);
		}
		throw error;
	}

	return <MembersPanel />;
}
