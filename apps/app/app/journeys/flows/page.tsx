import { EmptyState } from "@repo/design-system/components/empty-state";
import { MessageSquareIcon } from "lucide-react";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";

export const metadata: Metadata = { title: "WhatsApp Flows" };

const JourneysFlowsPage = () => {
	return (
		<AppShell
			breadcrumbs={[
				{ label: "Journeys", href: "/journeys" },
				{ label: "WhatsApp Flows" },
			]}
			description="Interactive, multi-step forms you can send directly inside WhatsApp chats."
			title="WhatsApp Flows"
		>
			<div className="flex flex-col gap-6">
				<div className="max-w-2xl text-sm text-muted-foreground">
					WhatsApp Flows let you collect structured information from contacts
					without leaving the conversation — think sign-ups, bookings, surveys
					and checkout-style forms rendered natively in the WhatsApp client.
				</div>

				<EmptyState
					icon={MessageSquareIcon}
					title="Flows coming soon"
					description="We're building WhatsApp Flows support — the ability to send interactive, multi-step forms directly in chat. For now, use Journeys to design automations."
					action={{ label: "Open Journeys", href: "/journeys" }}
					secondaryAction={{
						label: "Read the Flows docs",
						href: "https://docs.switchbord.ai",
					}}
				/>
			</div>
		</AppShell>
	);
};

export default JourneysFlowsPage;
