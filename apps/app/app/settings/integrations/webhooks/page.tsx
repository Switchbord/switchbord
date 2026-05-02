import { InboundWebhookConfigurator } from "@/components/inbound-webhook-configurator";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export default async function SettingsWebhooksPage() {
	await requireDeveloperConfigAccess();

	return <InboundWebhookConfigurator />;
}
