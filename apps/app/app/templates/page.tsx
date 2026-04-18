import { listTemplates } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { TemplatesWorkspace } from "@/components/templates-workspace";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Templates" };

const TemplatesPage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const templates = await listTemplates(50, 0, workspaceId);

	return (
		<AppShell
			description="Provider-approved templates mirrored locally for safe sends and validation."
			title="Templates"
		>
			<TemplatesWorkspace initialTemplates={templates} />
		</AppShell>
	);
};

export default TemplatesPage;
