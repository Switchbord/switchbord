"use client";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@repo/design-system/components/ui/alert-dialog";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@repo/design-system/components/ui/empty";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@repo/design-system/components/ui/sheet";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import {
	Tabs,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import { TagInput } from "@repo/design-system/components/ui/tag-input";
import type { Contact } from "@repo/domain";
import {
	ContactRoundIcon,
	MailIcon,
	MessageSquareIcon,
	PencilIcon,
	PhoneIcon,
	PlusIcon,
	ShieldCheckIcon,
	Trash2Icon,
	UploadIcon,
} from "lucide-react";
import Link from "next/link";
import {
	useCallback,
	useDeferredValue,
	useMemo,
	useRef,
	useState,
	useTransition,
} from "react";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import { type BulkAction, BulkActionBar } from "./bulk-action-bar";
import { ContactCustomFields } from "./contact-custom-fields";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ContactFormData = {
	displayName: string;
	phoneE164: string;
	tags: string[];
};

type SheetMode = "add" | "edit";

const E164_REGEX = /^\+[1-9]\d{1,14}$/;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const subscriberVariant = (status: Contact["subscriberStatus"]) => {
	switch (status) {
		case "subscribed":
			return "secondary";
		case "blocked":
			return "destructive";
		case "unsubscribed":
			return "outline";
		case "pending":
			return "outline";
		default:
			return "outline";
	}
};

const subscriberFilters = [
	{ label: "All", value: "all" },
	{ label: "Subscribed", value: "subscribed" },
	{ label: "Pending", value: "pending" },
	{ label: "Unsubscribed", value: "unsubscribed" },
	{ label: "Blocked", value: "blocked" },
] as const;

type SubscriberFilter = (typeof subscriberFilters)[number]["value"];

const formatCurrency = (value: number) =>
	new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: 0,
	}).format(value);

const formatDateTime = (value: string | undefined) =>
	value ? new Date(value).toLocaleString() : "No activity";

const metricValueClassName = "text-2xl font-semibold tracking-tight";

// Extract metadata.tags (string[]) from a contact row
const getMetaTags = (contact: Contact): string[] => {
	// The Contact domain type doesn't expose metadata directly, but our tags
	// from CRUD ops are stored in metadata.tags. The domain Contact.tags is the
	// legacy tag_links system (with tone). For CRUD we read from the API response
	// after mutation. The initialContacts come from the server, so we look at
	// the legacy tags list for the label strings as a fallback.
	return contact.tags.map((t) => t.label);
};

// ---------------------------------------------------------------------------
// Contact Sheet (Add / Edit)
// ---------------------------------------------------------------------------

type ContactSheetProps = {
	open: boolean;
	mode: SheetMode;
	initial?: Contact;
	allTags: string[];
	onClose: () => void;
	onSaved: (contact: Contact) => void;
};

const ContactSheet = ({
	open,
	mode,
	initial,
	allTags,
	onClose,
	onSaved,
}: ContactSheetProps) => {
	const [form, setForm] = useState<ContactFormData>(() => ({
		displayName: initial?.name ?? "",
		phoneE164: initial?.phoneNumber ?? "",
		tags: initial ? getMetaTags(initial) : [],
	}));
	const [saving, setSaving] = useState(false);
	const [errors, setErrors] = useState<Partial<ContactFormData>>({});

	// Reset form when sheet opens with new contact
	const prevOpenRef = useRef(open);
	if (prevOpenRef.current !== open && open) {
		prevOpenRef.current = open;
		setForm({
			displayName: initial?.name ?? "",
			phoneE164: initial?.phoneNumber ?? "",
			tags: initial ? getMetaTags(initial) : [],
		});
		setErrors({});
	}
	prevOpenRef.current = open;

	const validate = (): boolean => {
		const next: Partial<ContactFormData> = {};
		if (!form.displayName.trim())
			next.displayName = "Display name is required.";
		if (!form.phoneE164.trim()) {
			next.phoneE164 = "Phone number is required.";
		} else if (!E164_REGEX.test(form.phoneE164.trim())) {
			next.phoneE164 = "Phone must be in E.164 format (e.g. +155****4567).";
		}
		setErrors(next);
		return Object.keys(next).length === 0;
	};

	const handleSubmit = async () => {
		if (!validate()) return;
		setSaving(true);
		try {
			const tags = form.tags.filter(Boolean);

			let res: Response;
			if (mode === "add") {
				res = await fetch("/api/contacts", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						displayName: form.displayName.trim(),
						phoneE164: form.phoneE164.trim(),
						tags,
					}),
				});
			} else {
				res = await fetch(`/api/contacts/${initial?.id}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						displayName: form.displayName.trim(),
						phoneE164: form.phoneE164.trim(),
						tags,
					}),
				});
			}

			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string };
				if (body.error === "contact_phone_duplicate") {
					setErrors({
						phoneE164: "A contact with this phone number already exists.",
					});
				} else {
					setErrors({
						displayName: `Save failed: ${body.error ?? "unknown error"}`,
					});
				}
				return;
			}

			const body = (await res.json()) as { contact: Contact };
			onSaved(body.contact);
			onClose();
		} finally {
			setSaving(false);
		}
	};

	return (
		<Sheet open={open} onOpenChange={(v) => !v && onClose()}>
			<SheetContent className="w-full sm:max-w-md">
				<SheetHeader>
					<SheetTitle>
						{mode === "add" ? "Add contact" : "Edit contact"}
					</SheetTitle>
					<SheetDescription>
						{mode === "add"
							? "Create a new contact in this workspace."
							: "Update contact details."}
					</SheetDescription>
				</SheetHeader>

				<div className="mt-6 flex flex-col gap-6 px-6">
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="contact-display-name">
								Display name
							</FieldLabel>
							<Input
								id="contact-display-name"
								placeholder="Jane Smith"
								value={form.displayName}
								onChange={(e) =>
									setForm((f) => ({ ...f, displayName: e.target.value }))
								}
								disabled={saving}
							/>
							{errors.displayName && (
								<FieldError>{errors.displayName}</FieldError>
							)}
						</Field>

						<Field>
							<FieldLabel htmlFor="contact-phone">Phone (E.164)</FieldLabel>
							<Input
								id="contact-phone"
								placeholder="+155****4567"
								value={form.phoneE164}
								onChange={(e) =>
									setForm((f) => ({ ...f, phoneE164: e.target.value }))
								}
								disabled={saving}
							/>
							<FieldDescription>
								Must start with + and country code, digits only after.
							</FieldDescription>
							{errors.phoneE164 && <FieldError>{errors.phoneE164}</FieldError>}
						</Field>

						<Field>
							<FieldLabel htmlFor="contact-tags">Tags (optional)</FieldLabel>
							<TagInput
								id="contact-tags"
								placeholder="vip, support, retail"
								value={form.tags}
								onChange={(tags) => setForm((f) => ({ ...f, tags }))}
								suggestions={allTags}
								disabled={saving}
							/>
							<FieldDescription>
								Press Enter or comma to add. Suggestions appear as you type.
							</FieldDescription>
						</Field>
					</FieldGroup>
				</div>

				<SheetFooter className="mt-6 px-6">
					<Button variant="outline" onClick={onClose} disabled={saving}>
						Cancel
					</Button>
					<Button onClick={handleSubmit} disabled={saving}>
						{saving
							? "Saving…"
							: mode === "add"
								? "Add contact"
								: "Save changes"}
					</Button>
				</SheetFooter>
			</SheetContent>
		</Sheet>
	);
};

// ---------------------------------------------------------------------------
// Delete confirmation dialog
// ---------------------------------------------------------------------------

type DeleteDialogProps = {
	contact: Contact | null;
	onClose: () => void;
	onDeleted: (contactId: string) => void;
};

const DeleteDialog = ({ contact, onClose, onDeleted }: DeleteDialogProps) => {
	const [deleting, setDeleting] = useState(false);

	const handleDelete = async () => {
		if (!contact) return;
		setDeleting(true);
		try {
			const res = await fetch(`/api/contacts/${contact.id}`, {
				method: "DELETE",
			});
			if (res.ok) {
				onDeleted(contact.id);
				onClose();
			}
		} finally {
			setDeleting(false);
		}
	};

	return (
		<AlertDialog open={!!contact} onOpenChange={(v) => !v && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete contact?</AlertDialogTitle>
					<AlertDialogDescription>
						This will permanently remove{" "}
						<span className="font-medium">{contact?.name}</span> (
						{contact?.phoneNumber}) from the workspace. This action cannot be
						undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
						onClick={handleDelete}
						disabled={deleting}
					>
						{deleting ? "Deleting…" : "Delete contact"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

// ---------------------------------------------------------------------------
// CSV Import
// ---------------------------------------------------------------------------

type CsvImportState = "idle" | "importing" | "done" | "error";

type CsvImportButtonProps = {
	onImported: (contacts: Contact[]) => void;
};

const CsvImportButton = ({ onImported }: CsvImportButtonProps) => {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [state, setState] = useState<CsvImportState>("idle");
	const [progress, setProgress] = useState<{ done: number; total: number }>({
		done: 0,
		total: 0,
	});
	const [, startTransition] = useTransition();

	const parseCsv = (
		text: string,
	): { name: string; phone: string; tags?: string }[] => {
		const lines = text.trim().split(/\r?\n/);
		if (lines.length < 2) return [];

		const headers = lines[0]
			.split(",")
			.map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ""));
		const nameIdx = headers.findIndex(
			(h) => h === "name" || h === "display_name" || h === "displayname",
		);
		const phoneIdx = headers.findIndex(
			(h) => h === "phone" || h === "phone_e164" || h === "phonee164",
		);
		const tagsIdx = headers.indexOf("tags");

		if (nameIdx === -1 || phoneIdx === -1) return [];

		return lines
			.slice(1)
			.map((line) => {
				const cols = line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
				return {
					name: cols[nameIdx] ?? "",
					phone: cols[phoneIdx] ?? "",
					tags: tagsIdx >= 0 ? cols[tagsIdx] : undefined,
				};
			})
			.filter((row) => row.name && row.phone);
	};

	const handleFile = async (file: File) => {
		const text = await file.text();
		const rows = parseCsv(text);
		if (rows.length === 0) {
			setState("error");
			return;
		}

		setState("importing");
		setProgress({ done: 0, total: rows.length });
		const imported: Contact[] = [];

		for (const row of rows) {
			try {
				const tags = row.tags
					? row.tags
							.split(";")
							.map((t) => t.trim())
							.filter(Boolean)
					: undefined;
				const res = await fetch("/api/contacts", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						displayName: row.name,
						phoneE164: row.phone,
						...(tags && tags.length > 0 ? { tags } : {}),
					}),
				});
				if (res.ok) {
					const body = (await res.json()) as { contact: Contact };
					imported.push(body.contact);
				}
			} catch {
				// skip failed rows
			}
			startTransition(() => {
				setProgress((p) => ({ ...p, done: p.done + 1 }));
			});
		}

		setState("done");
		onImported(imported);
		setTimeout(() => setState("idle"), 3000);
	};

	const label =
		state === "importing"
			? `Importing ${progress.done}/${progress.total}…`
			: state === "done"
				? "Import complete"
				: state === "error"
					? "No valid rows found"
					: "Import CSV";

	return (
		<>
			<input
				accept=".csv,text/csv"
				className="sr-only"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) handleFile(file);
					e.target.value = "";
				}}
				ref={fileInputRef}
				type="file"
			/>
			<Button
				disabled={state === "importing"}
				onClick={() => fileInputRef.current?.click()}
				variant="outline"
			>
				<UploadIcon />
				{label}
			</Button>
		</>
	);
};

// ---------------------------------------------------------------------------
// Main ContactsWorkspace
// ---------------------------------------------------------------------------

export const ContactsWorkspace = ({
	initialContacts,
	workspaceId,
}: {
	initialContacts: Contact[];
	workspaceId: string;
}) => {
	const [contacts, setContacts] = useState(initialContacts);
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<SubscriberFilter>("all");
	const [selectedId, setSelectedId] = useState(initialContacts[0]?.id ?? "");
	const deferredQuery = useDeferredValue(query);

	// Bulk selection state
	const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(
		new Set(),
	);
	const [bulkLoading, setBulkLoading] = useState(false);
	const lastClickedIndexRef = useRef<number | null>(null);

	// Sheet state
	const [sheetOpen, setSheetOpen] = useState(false);
	const [sheetMode, setSheetMode] = useState<SheetMode>("add");
	const [sheetContact, setSheetContact] = useState<Contact | undefined>(
		undefined,
	);

	// Delete dialog state
	const [deleteTarget, setDeleteTarget] = useState<Contact | null>(null);

	const filteredContacts = useMemo(() => {
		const normalizedQuery = deferredQuery.trim().toLowerCase();
		return contacts.filter((contact) => {
			if (statusFilter !== "all" && contact.subscriberStatus !== statusFilter) {
				return false;
			}
			if (!normalizedQuery) return true;
			return [
				contact.name,
				contact.externalReferenceId,
				contact.phoneNumber,
				contact.email,
				contact.locale,
				...contact.tags.map(({ label }) => label),
			]
				.filter(Boolean)
				.join(" ")
				.toLowerCase()
				.includes(normalizedQuery);
		});
	}, [deferredQuery, contacts, statusFilter]);

	const allTags = useMemo(
		() => [
			...new Set(
				contacts.flatMap((c) => c.tags.map((t) => t.label.toLowerCase())),
			),
		],
		[contacts],
	);

	const selectedContact =
		filteredContacts.find((c) => c.id === selectedId) ??
		filteredContacts[0] ??
		null;

	// BORD-326: Publish contacts context.
	usePublishMargaretContext({
		kind: "contacts",
		selectedContactId: selectedContact?.id,
		filters: {
			status: statusFilter !== "all" ? statusFilter : undefined,
		},
		listSize: filteredContacts.length,
	});

	const subscribedCount = contacts.filter(
		({ subscriberStatus }) => subscriberStatus === "subscribed",
	).length;
	const blockedCount = contacts.filter(
		({ subscriberStatus }) => subscriberStatus === "blocked",
	).length;
	const averageLifetimeValue =
		contacts.reduce(($total, { lifetimeValue }) => $total + lifetimeValue, 0) /
		Math.max(contacts.length, 1);

	// ── Bulk selection helpers ──

	const allFilteredSelected =
		filteredContacts.length > 0 &&
		filteredContacts.every((c) => selectedContactIds.has(c.id));

	const toggleContactSelection = useCallback(
		(contactId: string, shiftKey: boolean, currentIndex: number) => {
			setSelectedContactIds((prev) => {
				const next = new Set(prev);

				if (shiftKey && lastClickedIndexRef.current !== null) {
					// Range selection: select all contacts between last clicked and current
					const start = Math.min(lastClickedIndexRef.current, currentIndex);
					const end = Math.max(lastClickedIndexRef.current, currentIndex);
					for (let i = start; i <= end; i++) {
						next.add(filteredContacts[i].id);
					}
				} else {
					// Toggle single
					if (next.has(contactId)) {
						next.delete(contactId);
					} else {
						next.add(contactId);
					}
				}

				return next;
			});
			lastClickedIndexRef.current = currentIndex;
		},
		[filteredContacts],
	);

	const selectAll = useCallback(() => {
		setSelectedContactIds(new Set(filteredContacts.map((c) => c.id)));
	}, [filteredContacts]);

	const clearSelection = useCallback(() => {
		setSelectedContactIds(new Set());
		lastClickedIndexRef.current = null;
	}, []);

	// ── Bulk action handler ──

	const handleBulkAction = useCallback(
		async (action: BulkAction) => {
			const ids = [...selectedContactIds];
			if (ids.length === 0 && action !== "export") return;

			setBulkLoading(true);
			try {
				switch (action) {
					case "tag-add":
					case "tag-remove": {
						// For now, use a simple prompt to get tag names
						// In a production app this would be a tag picker dialog
						const tagLabels = prompt(
							action === "tag-add"
								? "Enter tag labels to add (comma-separated):"
								: "Enter tag labels to remove (comma-separated):",
						);
						if (!tagLabels?.trim()) break;

						const tagNames = tagLabels
							.split(",")
							.map((t) => t.trim())
							.filter(Boolean);

						// Resolve tag IDs from labels using the contact data
						const tagMap = new Map<string, string>();
						for (const c of contacts) {
							for (const t of c.tags) {
								tagMap.set(t.label.toLowerCase(), t.id);
							}
						}
						const tagIds = tagNames
							.map((name) => tagMap.get(name.toLowerCase()))
							.filter(Boolean) as string[];

						if (tagIds.length === 0) {
							alert(
								"No matching tags found. Create tags first via the contact editor.",
							);
							break;
						}

						const res = await fetch("/api/contacts/bulk", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								action: "tag",
								contactIds: ids,
								tagIds,
								tagAction: action === "tag-add" ? "add" : "remove",
							}),
						});
						if (res.ok) {
							const result = (await res.json()) as { contactsAffected: number };
							alert(
								`Tags ${action === "tag-add" ? "added to" : "removed from"} ${result.contactsAffected} contacts.`,
							);
							clearSelection();
						}
						break;
					}

					case "segment": {
						const segmentId = prompt("Enter segment ID to add contacts to:");
						if (!segmentId?.trim()) break;

						const res = await fetch("/api/contacts/bulk", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								action: "segment",
								contactIds: ids,
								segmentId: segmentId.trim(),
							}),
						});
						if (res.ok) {
							const result = (await res.json()) as { contactsAdded: number };
							alert(`Added ${result.contactsAdded} contacts to segment.`);
							clearSelection();
						}
						break;
					}

					case "delete": {
						const res = await fetch("/api/contacts/bulk", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								action: "delete",
								contactIds: ids,
							}),
						});
						if (res.ok) {
							const result = (await res.json()) as { contactsDeleted: number };
							// Remove deleted contacts from local state
							const deletedSet = new Set(ids);
							setContacts((prev) => prev.filter((c) => !deletedSet.has(c.id)));
							setSelectedId((prev) => {
								if (deletedSet.has(prev)) {
									const remaining = contacts.filter(
										(c) => !deletedSet.has(c.id),
									);
									return remaining[0]?.id ?? "";
								}
								return prev;
							});
							clearSelection();
							alert(`Deleted ${result.contactsDeleted} contacts.`);
						}
						break;
					}

					case "export": {
						const res = await fetch("/api/contacts/bulk", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								action: "export",
								contactIds: ids.length > 0 ? ids : undefined,
							}),
						});
						if (res.ok) {
							const csv = await res.text();
							// Download as file
							const blob = new Blob([csv], { type: "text/csv" });
							const url = URL.createObjectURL(blob);
							const a = document.createElement("a");
							a.href = url;
							a.download = `contacts-export-${new Date().toISOString().slice(0, 10)}.csv`;
							document.body.appendChild(a);
							a.click();
							document.body.removeChild(a);
							URL.revokeObjectURL(url);
							clearSelection();
						}
						break;
					}
				}
			} catch (err) {
				console.error("Bulk action failed:", err);
			} finally {
				setBulkLoading(false);
			}
		},
		[selectedContactIds, contacts, clearSelection],
	);

	// CRUD handlers
	const handleContactSaved = (contact: Contact) => {
		setContacts((prev) => {
			const idx = prev.findIndex((c) => c.id === contact.id);
			if (idx >= 0) {
				const next = [...prev];
				next[idx] = contact;
				return next;
			}
			return [contact, ...prev];
		});
		setSelectedId(contact.id);
	};

	const handleContactDeleted = (contactId: string) => {
		setContacts((prev) => prev.filter((c) => c.id !== contactId));
		setSelectedId((prev) => {
			if (prev === contactId) {
				const remaining = contacts.filter((c) => c.id !== contactId);
				return remaining[0]?.id ?? "";
			}
			return prev;
		});
	};

	const handleImported = (imported: Contact[]) => {
		setContacts((prev) => [...imported, ...prev]);
	};

	const openAddSheet = () => {
		setSheetMode("add");
		setSheetContact(undefined);
		setSheetOpen(true);
	};

	const openEditSheet = (contact: Contact) => {
		setSheetMode("edit");
		setSheetContact(contact);
		setSheetOpen(true);
	};

	return (
		<>
			<ContactSheet
				initial={sheetContact}
				mode={sheetMode}
				allTags={allTags}
				onClose={() => setSheetOpen(false)}
				onSaved={handleContactSaved}
				open={sheetOpen}
			/>

			<DeleteDialog
				contact={deleteTarget}
				onClose={() => setDeleteTarget(null)}
				onDeleted={handleContactDeleted}
			/>

			<div className="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_420px]">
				<div className="flex flex-col gap-6">
					{/* Metrics */}
					<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
						<Card className="border-border/70">
							<CardHeader className="gap-2">
								<CardDescription>Total contacts</CardDescription>
								<CardTitle className={metricValueClassName}>
									{contacts.length}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-sm text-muted-foreground">
								Unified contact ledger across inbox, campaigns, and journeys.
							</CardContent>
						</Card>
						<Card className="border-border/70">
							<CardHeader className="gap-2">
								<CardDescription>Subscribed</CardDescription>
								<CardTitle className={metricValueClassName}>
									{Math.round(
										(subscribedCount / Math.max(contacts.length, 1)) * 100,
									)}
									%
								</CardTitle>
							</CardHeader>
							<CardContent className="text-sm text-muted-foreground">
								{subscribedCount} contacts are currently eligible for standard
								sends.
							</CardContent>
						</Card>
						<Card className="border-border/70">
							<CardHeader className="gap-2">
								<CardDescription>Suppressed</CardDescription>
								<CardTitle className={metricValueClassName}>
									{blockedCount}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-sm text-muted-foreground">
								Blocked contacts must stay out of campaign and journey sends.
							</CardContent>
						</Card>
						<Card className="border-border/70">
							<CardHeader className="gap-2">
								<CardDescription>Average LTV</CardDescription>
								<CardTitle className={metricValueClassName}>
									{formatCurrency(averageLifetimeValue)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-sm text-muted-foreground">
								Useful for deciding escalation and retention playbooks.
							</CardContent>
						</Card>
					</div>

					{/* Contact ledger */}
					<Card className="border-border/70">
						<CardHeader className="gap-4">
							<div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
								<div className="flex flex-col gap-1">
									<CardTitle>Contact ledger</CardTitle>
									<CardDescription>
										Search, add, edit, and remove contacts. Click a row to
										inspect. Shift+click to range-select.
									</CardDescription>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<CsvImportButton onImported={handleImported} />
									<Button onClick={openAddSheet}>
										<PlusIcon />
										Add contact
									</Button>
								</div>
							</div>
							<div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
								<Input
									className="w-full lg:max-w-sm"
									onChange={(e) => setQuery(e.target.value)}
									placeholder="Search contacts, phones, tags, or IDs"
									value={query}
								/>
								<Tabs
									onValueChange={(value) =>
										setStatusFilter(value as SubscriberFilter)
									}
									value={statusFilter}
								>
									<TabsList>
										{subscriberFilters.map((filter) => (
											<TabsTrigger key={filter.value} value={filter.value}>
												{filter.label}
											</TabsTrigger>
										))}
									</TabsList>
								</Tabs>
							</div>

							{/* Bulk action bar */}
							<BulkActionBar
								selectedCount={selectedContactIds.size}
								totalCount={filteredContacts.length}
								allSelected={allFilteredSelected}
								onSelectAll={selectAll}
								onClearSelection={clearSelection}
								onAction={handleBulkAction}
								loading={bulkLoading}
							/>
						</CardHeader>
						<CardContent>
							{filteredContacts.length === 0 ? (
								<Empty>
									<EmptyHeader>
										<EmptyMedia variant="icon">
											<ContactRoundIcon />
										</EmptyMedia>
										<EmptyTitle>No contacts match this view</EmptyTitle>
										<EmptyDescription>
											Clear the search or change the filter to see more, or add
											a new contact.
										</EmptyDescription>
									</EmptyHeader>
									<EmptyContent>
										<Button onClick={openAddSheet}>
											<PlusIcon />
											Add contact
										</Button>
									</EmptyContent>
								</Empty>
							) : (
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead className="w-10">
												<Checkbox
													checked={
														allFilteredSelected
															? true
															: selectedContactIds.size > 0
																? "indeterminate"
																: false
													}
													onCheckedChange={(checked) => {
														if (checked) {
															selectAll();
														} else {
															clearSelection();
														}
													}}
													aria-label="Select all contacts"
												/>
											</TableHead>
											<TableHead>Contact</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Tags</TableHead>
											<TableHead>Last inbound</TableHead>
											<TableHead className="w-20 text-right">Actions</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{filteredContacts.map((contact, index) => (
											<TableRow
												className="cursor-pointer"
												data-state={
													selectedContact?.id === contact.id
														? "selected"
														: undefined
												}
												key={contact.id}
												onClick={(e) => {
													if (e.shiftKey) {
														e.preventDefault();
														toggleContactSelection(contact.id, true, index);
													} else {
														setSelectedId(contact.id);
													}
												}}
											>
												<TableCell>
													<Checkbox
														checked={selectedContactIds.has(contact.id)}
														onCheckedChange={(_checked) => {
															toggleContactSelection(contact.id, false, index);
														}}
														onClick={(e) => {
															e.stopPropagation();
														}}
														aria-label={`Select ${contact.name}`}
													/>
												</TableCell>
												<TableCell>
													<div className="flex items-center gap-3">
														<div className="flex flex-col gap-1">
															<div className="font-medium">{contact.name}</div>
															<div className="text-xs text-muted-foreground">
																{contact.phoneNumber}
															</div>
														</div>
													</div>
												</TableCell>
												<TableCell>
													<Badge
														variant={subscriberVariant(
															contact.subscriberStatus,
														)}
													>
														{contact.subscriberStatus}
													</Badge>
												</TableCell>
												<TableCell>
													<div className="flex flex-wrap gap-1">
														{contact.tags.slice(0, 3).map((tag) => (
															<Badge key={tag.id} variant="outline">
																{tag.label}
															</Badge>
														))}
														{contact.tags.length > 3 && (
															<Badge variant="outline">
																+{contact.tags.length - 3}
															</Badge>
														)}
													</div>
												</TableCell>
												<TableCell>
													{formatDateTime(contact.lastInboundAt)}
												</TableCell>
												<TableCell>
													<div className="flex items-center justify-end gap-1">
														<Button
															aria-label="Edit contact"
															onClick={(e) => {
																e.stopPropagation();
																openEditSheet(contact);
															}}
															size="icon"
															variant="ghost"
														>
															<PencilIcon className="size-4" />
														</Button>
														<Button
															aria-label="Delete contact"
															className="text-destructive hover:text-destructive"
															onClick={(e) => {
																e.stopPropagation();
																setDeleteTarget(contact);
															}}
															size="icon"
															variant="ghost"
														>
															<Trash2Icon className="size-4" />
														</Button>
													</div>
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							)}
						</CardContent>
					</Card>
				</div>

				{/* Contact detail panel */}
				<Card className="border-border/70">
					<CardHeader className="gap-4">
						<div className="flex items-start justify-between gap-3">
							<div className="flex flex-col gap-1">
								<CardDescription>Selected contact</CardDescription>
								<CardTitle>
									{selectedContact?.name ?? "No contact selected"}
								</CardTitle>
							</div>
							{selectedContact ? (
								<Badge
									variant={subscriberVariant(selectedContact.subscriberStatus)}
								>
									{selectedContact.subscriberStatus}
								</Badge>
							) : null}
						</div>
						{selectedContact ? (
							<div className="flex flex-wrap gap-2">
								<Button asChild size="sm">
									<Link href="/inbox">
										<MessageSquareIcon data-icon="inline-start" />
										Open inbox
									</Link>
								</Button>
								<Button
									onClick={() => openEditSheet(selectedContact)}
									size="sm"
									variant="outline"
								>
									<PencilIcon data-icon="inline-start" />
									Edit
								</Button>
								<Button
									className="text-destructive hover:text-destructive"
									onClick={() => setDeleteTarget(selectedContact)}
									size="sm"
									variant="outline"
								>
									<Trash2Icon data-icon="inline-start" />
									Delete
								</Button>
							</div>
						) : null}
					</CardHeader>
					<CardContent>
						{selectedContact ? (
							<div className="flex flex-col gap-6">
								<div className="grid gap-3 rounded-xl border border-border/70 bg-muted/20 p-4">
									<div className="flex items-center gap-2 text-sm">
										<PhoneIcon className="size-4 text-muted-foreground" />
										<span>{selectedContact.phoneNumber}</span>
									</div>
									<div className="flex items-center gap-2 text-sm">
										<MailIcon className="size-4 text-muted-foreground" />
										<span>{selectedContact.email ?? "No email on file"}</span>
									</div>
									<div className="flex items-center gap-2 text-sm">
										<ShieldCheckIcon className="size-4 text-muted-foreground" />
										<span>Locale {selectedContact.locale}</span>
									</div>
								</div>

								<div className="grid gap-3 sm:grid-cols-2">
									<div className="rounded-xl border border-border/70 p-4">
										<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
											Orders
										</div>
										<div className="mt-2 text-2xl font-semibold">
											{selectedContact.totalOrders}
										</div>
									</div>
									<div className="rounded-xl border border-border/70 p-4">
										<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
											Lifetime value
										</div>
										<div className="mt-2 text-2xl font-semibold">
											{formatCurrency(selectedContact.lifetimeValue)}
										</div>
									</div>
								</div>

								<div className="flex flex-col gap-3">
									<div className="text-sm font-medium">Tags</div>
									<div className="flex flex-wrap gap-2">
										{selectedContact.tags.length > 0 ? (
											selectedContact.tags.map((tag) => (
												<Badge key={tag.id} variant="outline">
													{tag.label}
												</Badge>
											))
										) : (
											<Badge variant="outline">No tags yet</Badge>
										)}
									</div>
								</div>

								<ContactCustomFields
									contactId={selectedContact.id}
									workspaceId={workspaceId}
								/>

								<Separator />

								<div className="rounded-xl border border-border/70 bg-muted/20 p-4 text-sm text-muted-foreground">
									Last inbound: {formatDateTime(selectedContact.lastInboundAt)}
									<br />
									Last outbound:{" "}
									{formatDateTime(selectedContact.lastOutboundAt)}
								</div>
							</div>
						) : (
							<Empty className="min-h-[420px]">
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<ContactRoundIcon />
									</EmptyMedia>
									<EmptyTitle>No contact selected</EmptyTitle>
									<EmptyDescription>
										Pick a contact from the ledger to inspect profile data,
										subscriber state, and operator notes.
									</EmptyDescription>
								</EmptyHeader>
							</Empty>
						)}
					</CardContent>
				</Card>
			</div>
		</>
	);
};
