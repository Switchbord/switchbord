import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { listWhatsappFlows } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { WhatsappFlowsWorkspace } from "@/components/whatsapp-flows-workspace";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "WhatsApp Flows" };

const loadStarterFlowJson = async () => {
	try {
		return await readFile(
			join(
				process.cwd(),
				"..",
				"..",
				"planning",
				"flows",
				"futura_quote_interest.flow.json",
			),
			"utf8",
		);
	} catch {
		return JSON.stringify(
			{
				version: "5.0",
				screens: [
					{
						id: "QUOTE_INTEREST",
						title: "Quote interest",
						terminal: true,
						success: true,
						layout: {
							type: "SingleColumnLayout",
							children: [
								{ type: "TextHeading", text: "Request a quote" },
								{
									type: "Footer",
									label: "Submit",
									"on-click-action": { name: "complete", payload: {} },
								},
							],
						},
					},
				],
			},
			null,
			2,
		);
	}
};

const WhatsappFlowsPage = async () => {
	const session = await requireSettingsAccess();
	const [flows, starterFlowJson] = await Promise.all([
		listWhatsappFlows(session.workspaceId),
		loadStarterFlowJson(),
	]);

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Journeys", href: "/journeys" },
				{ label: "Flows" },
			]}
			description="Runtime WhatsApp Flow registry for journey and campaign send paths."
			title="WhatsApp Flows"
		>
			<WhatsappFlowsWorkspace
				initialFlows={flows}
				publishSyncAvailable={false}
				starterFlowJson={starterFlowJson}
			/>
		</AppShell>
	);
};

export default WhatsappFlowsPage;
