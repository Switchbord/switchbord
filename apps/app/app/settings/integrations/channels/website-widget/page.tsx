import { listWebsiteWidgetChannelsForWorkspace } from "@repo/database";
import { WebsiteWidgetSettingsSection } from "@/components/website-widget-settings";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export default async function WebsiteWidgetChannelPage() {
	const { workspaceId } = await requireChannelConfigAccess();
	const widgets = await listWebsiteWidgetChannelsForWorkspace(workspaceId);

	return <WebsiteWidgetSettingsSection initialWidgets={widgets} />;
}
