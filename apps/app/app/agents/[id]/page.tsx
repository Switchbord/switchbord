import type { Route } from "next";
import { redirect } from "next/navigation";

const AgentDetailPage = async ({
	params,
}: {
	params: Promise<{ id: string }>;
}) => {
	const { id } = await params;
	redirect(`/agents/${id}/config` as Route);
};

export default AgentDetailPage;
