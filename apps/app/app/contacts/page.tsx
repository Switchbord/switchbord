import { listContacts } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { ContactsWorkspace } from "@/components/contacts-workspace";

export const metadata: Metadata = { title: "Contacts" };

const ContactsPage = async () => {
	const contacts = await listContacts();

	return (
		<AppShell
			description="Forward-only contact, consent, and segmentation state."
			title="Contacts"
		>
			<ContactsWorkspace initialContacts={contacts} />
		</AppShell>
	);
};

export default ContactsPage;
