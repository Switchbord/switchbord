import { redirect } from "next/navigation";
import { SettingsBillingSection } from "@/components/settings-billing";
import { requireBillingAccess } from "@/lib/settings-auth";

export default async function SettingsBillingPage() {
	try {
		await requireBillingAccess();
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			redirect("/sign-in" as never);
		}
		if (error instanceof Error && error.message === "forbidden") {
			redirect("/settings/general" as never);
		}
		throw error;
	}

	return <SettingsBillingSection />;
}
