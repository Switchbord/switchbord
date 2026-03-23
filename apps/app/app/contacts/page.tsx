import { listContacts } from "@repo/database";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { AppShell } from "@/components/app-shell";

const ContactsPage = async () => {
	const contacts = await listContacts();

	return (
		<AppShell
			description="Forward-only contact, consent, and segmentation state."
			title="Contacts"
		>
			<Card>
				<CardHeader>
					<CardTitle>Contact Ledger</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4">
					{contacts.map((contact) => (
						<div
							className="grid gap-2 rounded-xl border p-4 md:grid-cols-5"
							key={contact.id}
						>
							<div>
								<div className="font-medium">{contact.name}</div>
								<div className="text-sm text-muted-foreground">
									{contact.externalReferenceId}
								</div>
							</div>
							<div className="text-sm text-muted-foreground">
								{contact.phoneNumber}
							</div>
							<div className="text-sm text-muted-foreground">
								Status: {contact.subscriberStatus}
							</div>
							<div className="text-sm text-muted-foreground">
								Orders: {contact.totalOrders}
							</div>
							<div className="text-sm text-muted-foreground">
								LTV: ${contact.lifetimeValue}
							</div>
						</div>
					))}
				</CardContent>
			</Card>
		</AppShell>
	);
};

export default ContactsPage;
