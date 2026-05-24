import { getTemplateVersionPerformanceRollups } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { TemplatePerformanceTab } from "@/components/template-performance-tab";
import { TemplateSubnav } from "@/components/templates/template-subnav";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Template performance" };

const TemplatePerformancePage = async () => {
	const { workspaceId } = await requireTemplateManagementAccess();
	const rollups = await getTemplateVersionPerformanceRollups(workspaceId);

	return (
		<AppShell
			description="Version-pinned template send, delivery, read, reply, and quality/status rollups from durable database analytics."
			title="Template performance"
		>
			<div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
				<TemplateSubnav />
				<TemplatePerformanceTab data={rollups} />
			</div>
		</AppShell>
	);
};

export default TemplatePerformancePage;
