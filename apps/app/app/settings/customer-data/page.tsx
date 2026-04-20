import { RetentionSettingsSection } from "@/components/retention-settings";
import { SettingsCustomerDataSection } from "@/components/settings-customer-data";

export default function SettingsCustomerDataPage() {
	return (
		<>
			<SettingsCustomerDataSection />
			<RetentionSettingsSection />
		</>
	);
}
