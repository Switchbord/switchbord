import { listContactsFiltered } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { ContactsWorkspace } from "@/components/contacts-workspace";
import { withContactDisplayMedia } from "@/lib/contact-display";
import { requireContactManagementAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Contacts" };

const ContactsPage = async () => {
	const { workspaceId } = await requireContactManagementAccess();
	// Fetch the first 50 contacts for the initial render + the total count.
	// All search/filter requests go server-side via /api/contacts so 50 is fine
	// as a page-load snapshot — the client immediately hits the server on any query.
	const { contacts, totalCount } = await listContactsFiltered({
		workspaceId,
		limit: 50,
		offset: 0,
	});

	return (
		<AppShell
			description="Forward-only contact, consent, and segmentation state."
			title="Contacts"
		>
			<ContactsWorkspace
				initialContacts={contacts.map((contact) =>
					withContactDisplayMedia(contact),
				)}
				totalContactCount={totalCount}
				workspaceId={workspaceId}
			/>
		</AppShell>
	);
};

export default ContactsPage;
