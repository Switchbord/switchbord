import { RetentionSettingsSection } from "@/components/retention-settings";
import { SettingsCustomerDataSection } from "@/components/settings-customer-data";
import { requireCustomerDataAccess } from "@/lib/settings-auth";

export default async function SettingsCustomerDataPage() {
	await requireCustomerDataAccess();

	return (
		<>
			<SettingsCustomerDataSection />
			<RetentionSettingsSection />
		</>
	);
}
