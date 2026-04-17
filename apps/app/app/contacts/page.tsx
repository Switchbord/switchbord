import { listContacts } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { ContactsWorkspace } from "@/components/contacts-workspace";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Contacts" };

const ContactsPage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const contacts = await listContacts(50, 0, workspaceId);

	return (
		<AppShell
			description="Forward-only contact, consent, and segmentation state."
			title="Contacts"
		>
			<ContactsWorkspace initialContacts={contacts} workspaceId={workspaceId} />
		</AppShell>
	);
};

export default ContactsPage;
