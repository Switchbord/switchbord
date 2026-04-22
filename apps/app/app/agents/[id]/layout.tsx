import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { loadAgent } from "@/lib/load-agent";

/**
 * Layout for the agent-detail route group. Validates the agent exists
 * (scoped to the current workspace) and 404s otherwise. The actual
 * secondary nav bar lives at the top of each page so individual pages
 * retain control over their AppShell breadcrumbs and title.
 */
const AgentDetailLayout = async ({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ id: string }>;
}) => {
	const { id } = await params;
	const agent = await loadAgent(id);
	if (!agent) {
		notFound();
	}
	return <>{children}</>;
};

export default AgentDetailLayout;
