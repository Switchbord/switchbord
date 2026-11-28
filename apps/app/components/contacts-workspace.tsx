"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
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
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import {
	formatPhoneInternational,
	PhoneInput,
} from "@repo/design-system/components/ui/phone-input";
import { Progress } from "@repo/design-system/components/ui/progress";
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
import { TagInput } from "@repo/design-system/components/ui/tag-input";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
import type { Contact } from "@repo/domain";
import {
	ContactRoundIcon,
	HelpCircleIcon,
	MailIcon,
	MessageSquareIcon,
	PencilIcon,
	PhoneIcon,
	PlusIcon,
	ShieldCheckIcon,
	TagIcon,
	Trash2Icon,
	UploadIcon,
	XIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	useCallback,
	useDeferredValue,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { FilterTabs } from "@/components/ui/filter-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import { BULK_CONTACT_IDS_MAX } from "@/lib/contacts-bulk-limits";
import { formatDateTime } from "@/lib/format-date";
import { type BulkAction, BulkActionBar } from "./bulk-action-bar";
import { ContactCustomFields } from "./contact-custom-fields";
import { TagPickerDialog } from "./tag-picker-dialog";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ContactFormData = {
	displayName: string;
	phoneE164: string;
	tags: string[];
};

type SheetMode = "add" | "edit";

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

const formatDateTime_contacts = (value: string | undefined) =>
	value ? formatDateTime(value) : "No activity";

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
							<FieldLabel htmlFor="contact-phone">Phone</FieldLabel>
							<PhoneInput
								id="contact-phone"
								value={form.phoneE164}
								onChange={(e164) => setForm((f) => ({ ...f, phoneE164: e164 }))}
								disabled={saving}
							/>
							<FieldDescription>
								Select your country then enter the local number.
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
//
// Flow (BORD-353):
//   1. User picks one or more CSV files.
//   2. For each file, we POST multipart to /api/contacts/import → receive importId.
//   3. We poll GET /api/contacts/import/:id every 1.5s until the job finishes.
//   4. After each file completes we call router.refresh() so the page re-fetches
//      contacts from the server (we can't return the created contact rows from
//      the API since they're inserted async by the worker).

type ImportErrorEntry = {
	row: number;
	reason: string;
	name?: string;
	phone?: string;
};

type ImportStatus =
	| "pending"
	| "processing"
	| "completed"
	| "failed"
	| "canceled";

type ImportStatusPayload = {
	id: string;
	status: ImportStatus;
	totalRows: number | null;
	processedRows: number;
	successfulRows: number;
	failedRows: number;
	errorReport: ImportErrorEntry[];
	lastError: string | null;
	originalFilename: string | null;
};

type FileProgress = {
	name: string;
	status: "uploading" | "queued" | "processing" | "completed" | "failed";
	total: number | null;
	processed: number;
	successful: number;
	failed: number;
	errors: ImportErrorEntry[];
	lastError: string | null;
};

type CsvImportButtonProps = {
	onImported: (contacts: Contact[]) => void;
};

const DOCS_URL = "https://docs.switchbord.ai/features/contacts-import";
const POLL_INTERVAL_MS = 1500;
const TERMINAL_STATUSES: ReadonlySet<ImportStatus> = new Set([
	"completed",
	"failed",
	"canceled",
]);

const sleep = (ms: number) =>
	new Promise<void>((resolve) => {
		setTimeout(resolve, ms);
	});

const CsvImportButton = ({ onImported }: CsvImportButtonProps) => {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const router = useRouter();
	const [isRunning, setIsRunning] = useState(false);
	const [currentIndex, setCurrentIndex] = useState(0);
	const [totalFiles, setTotalFiles] = useState(0);
	const [fileProgress, setFileProgress] = useState<FileProgress | null>(null);
	const [completedFiles, setCompletedFiles] = useState<FileProgress[]>([]);
	const [showErrors, setShowErrors] = useState(false);

	const allErrors = useMemo(() => {
		const rows: ImportErrorEntry[] = [];
		if (fileProgress) rows.push(...fileProgress.errors);
		for (const f of completedFiles) rows.push(...f.errors);
		return rows;
	}, [fileProgress, completedFiles]);

	const totalFailed = useMemo(() => {
		const current = fileProgress?.failed ?? 0;
		return completedFiles.reduce((sum, f) => sum + f.failed, 0) + current;
	}, [fileProgress, completedFiles]);

	const processFile = useCallback(async (file: File): Promise<FileProgress> => {
		const base: FileProgress = {
			name: file.name,
			status: "uploading",
			total: null,
			processed: 0,
			successful: 0,
			failed: 0,
			errors: [],
			lastError: null,
		};
		setFileProgress(base);

		const form = new FormData();
		form.append("file", file);

		let importId: string;
		try {
			const res = await fetch("/api/contacts/import", {
				method: "POST",
				body: form,
			});
			if (!res.ok) {
				const detail = await res.text().catch(() => "");
				const failed: FileProgress = {
					...base,
					status: "failed",
					lastError: `upload failed: ${res.status} ${detail}`.trim(),
				};
				setFileProgress(failed);
				return failed;
			}
			const body = (await res.json()) as { importId: string };
			importId = body.importId;
		} catch (err) {
			const failed: FileProgress = {
				...base,
				status: "failed",
				lastError:
					err instanceof Error ? err.message : "network error during upload",
			};
			setFileProgress(failed);
			return failed;
		}

		setFileProgress((prev) => (prev ? { ...prev, status: "queued" } : prev));

		// Poll. Max 20 minutes (safety net). Bounded for-loop keeps TS
		// strict-return analysis happy while still allowing an early
		// return on any terminal status.
		const MAX_POLL_ITERATIONS = Math.ceil((20 * 60 * 1000) / POLL_INTERVAL_MS);
		let lastProgress: FileProgress = base;
		for (let i = 0; i < MAX_POLL_ITERATIONS; i++) {
			await sleep(POLL_INTERVAL_MS);
			try {
				const res = await fetch(`/api/contacts/import/${importId}`);
				if (!res.ok) {
					continue;
				}
				const body = (await res.json()) as ImportStatusPayload;
				const next: FileProgress = {
					name: file.name,
					status:
						body.status === "pending"
							? "queued"
							: body.status === "processing"
								? "processing"
								: body.status === "completed"
									? "completed"
									: "failed",
					total: body.totalRows,
					processed: body.processedRows,
					successful: body.successfulRows,
					failed: body.failedRows,
					errors: body.errorReport ?? [],
					lastError: body.lastError,
				};
				setFileProgress(next);
				lastProgress = next;
				if (TERMINAL_STATUSES.has(body.status)) {
					return next;
				}
			} catch {
				// transient fetch error — retry on next tick
			}
		}
		// Poll deadline exceeded without reaching terminal status.
		const timedOut: FileProgress = {
			...lastProgress,
			status: "failed",
			lastError:
				lastProgress.lastError ?? "timed out waiting for import to finish",
		};
		setFileProgress(timedOut);
		return timedOut;
	}, []);

	const handleFiles = useCallback(
		async (files: File[]) => {
			if (files.length === 0) return;
			setIsRunning(true);
			setTotalFiles(files.length);
			setCompletedFiles([]);
			const done: FileProgress[] = [];
			for (let i = 0; i < files.length; i++) {
				setCurrentIndex(i);
				const result = await processFile(files[i]);
				done.push(result);
				setCompletedFiles([...done]);
				// Trigger a server re-render so new contacts show up in the list.
				router.refresh();
			}
			setFileProgress(null);
			setIsRunning(false);
			// Keep `onImported` contract — we cannot enumerate the created rows
			// client-side; router.refresh() re-fetches the server-rendered page.
			onImported([]);
		},
		[onImported, processFile, router],
	);

	const buttonLabel = isRunning
		? totalFiles > 1
			? `Importing ${currentIndex + 1}/${totalFiles}…`
			: fileProgress?.status === "uploading"
				? "Uploading…"
				: fileProgress?.status === "queued"
					? "Queued…"
					: fileProgress?.status === "processing"
						? `Processing ${fileProgress.processed}${fileProgress.total ? `/${fileProgress.total}` : ""}…`
						: "Importing…"
		: "Import CSV";

	const progressPct = (() => {
		if (!fileProgress) return 0;
		if (fileProgress.status === "completed") return 100;
		if (fileProgress.total && fileProgress.total > 0) {
			return Math.min(
				100,
				Math.round((fileProgress.processed / fileProgress.total) * 100),
			);
		}
		return fileProgress.status === "uploading" ? 5 : 15;
	})();

	return (
		<>
			<input
				accept=".csv,text/csv"
				className="sr-only"
				multiple
				onChange={(e) => {
					const files = Array.from(e.target.files ?? []);
					if (files.length > 0) handleFiles(files);
					e.target.value = "";
				}}
				ref={fileInputRef}
				type="file"
			/>
			<div className="flex items-center gap-2">
				<Button
					disabled={isRunning}
					onClick={() => fileInputRef.current?.click()}
					variant="outline"
				>
					<UploadIcon />
					{buttonLabel}
				</Button>
				<TooltipProvider delayDuration={150}>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								aria-label="CSV format help"
								className="h-8 w-8"
								size="icon"
								type="button"
								variant="ghost"
							>
								<HelpCircleIcon className="h-4 w-4" />
							</Button>
						</TooltipTrigger>
						<TooltipContent className="max-w-xs text-sm">
							<p className="mb-1">
								Upload a CSV with <code>name</code>, <code>phone</code> columns.
							</p>
							<p className="mb-2">
								Tags go in a semicolon-separated <code>tags</code> column.
							</p>
							<Link
								className="underline underline-offset-2"
								href={DOCS_URL}
								rel="noreferrer"
								target="_blank"
							>
								Read the full format guide →
							</Link>
						</TooltipContent>
					</Tooltip>
				</TooltipProvider>
			</div>

			{(isRunning || completedFiles.length > 0) && (
				<div className="mt-2 flex flex-col gap-2 rounded-md border bg-muted/30 p-3 text-xs">
					{isRunning && fileProgress ? (
						<div className="flex flex-col gap-1">
							<div className="flex items-center justify-between">
								<span className="font-medium">
									{totalFiles > 1
										? `File ${currentIndex + 1} / ${totalFiles}: `
										: ""}
									{fileProgress.name}
								</span>
								<span className="text-muted-foreground">
									{fileProgress.status === "uploading" && "Uploading…"}
									{fileProgress.status === "queued" && "Queued"}
									{fileProgress.status === "processing" &&
										`${fileProgress.processed}${fileProgress.total ? `/${fileProgress.total}` : ""}`}
									{fileProgress.status === "completed" && "Complete ✓"}
									{fileProgress.status === "failed" && "Failed"}
								</span>
							</div>
							<Progress value={progressPct} />
						</div>
					) : null}

					{!isRunning && completedFiles.length > 0 ? (
						<div className="flex flex-col gap-1">
							{completedFiles.map((f) => (
								<div
									className="flex items-center justify-between"
									key={`${f.name}-${f.processed}`}
								>
									<span className="truncate pr-2 font-medium">{f.name}</span>
									<span className="text-muted-foreground">
										{f.status === "completed"
											? `${f.successful} imported${f.failed > 0 ? `, ${f.failed} failed` : ""} ✓`
											: `Failed${f.lastError ? `: ${f.lastError}` : ""}`}
									</span>
								</div>
							))}
							{totalFailed > 0 ? (
								<div className="flex justify-end pt-1">
									<Button
										onClick={() => setShowErrors(true)}
										size="sm"
										variant="outline"
									>
										View {totalFailed} error{totalFailed === 1 ? "" : "s"}
									</Button>
								</div>
							) : null}
						</div>
					) : null}
				</div>
			)}

			<Dialog onOpenChange={setShowErrors} open={showErrors}>
				<DialogContent className="max-w-2xl">
					<DialogHeader>
						<DialogTitle>Import errors</DialogTitle>
						<DialogDescription>
							Rows that could not be imported. Fix them in your CSV and
							re-upload.
						</DialogDescription>
					</DialogHeader>
					<div className="max-h-96 overflow-auto">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead className="w-16">Row</TableHead>
									<TableHead>Name</TableHead>
									<TableHead>Phone</TableHead>
									<TableHead>Reason</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{allErrors.map((e) => (
									<TableRow key={`${e.row}-${e.reason}`}>
										<TableCell className="font-mono text-xs">{e.row}</TableCell>
										<TableCell>{e.name ?? "—"}</TableCell>
										<TableCell className="font-mono text-xs">
											{e.phone ?? "—"}
										</TableCell>
										<TableCell className="text-xs text-muted-foreground">
											{e.reason}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
					<DialogFooter>
						<Button onClick={() => setShowErrors(false)} variant="outline">
							Close
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};

// ---------------------------------------------------------------------------
// Main ContactsWorkspace
// ---------------------------------------------------------------------------

export const ContactsWorkspace = ({
	initialContacts,
	totalContactCount,
	workspaceId,
}: {
	initialContacts: Contact[];
	/** Total contacts in workspace (from server, for display). */
	totalContactCount?: number;
	workspaceId: string;
}) => {
	const router = useRouter();
	const [contacts, setContacts] = useState(initialContacts);
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<SubscriberFilter>("all");
	const [selectedId, setSelectedId] = useState(initialContacts[0]?.id ?? "");
	const deferredQuery = useDeferredValue(query);

	// Tag filter state (server-side)
	const [activeTagFilters, setActiveTagFilters] = useState<string[]>([]);
	const [workspaceTags, setWorkspaceTags] = useState<
		Array<{ id: string; label: string; tone: string }>
	>([]);
	const [serverTotalCount, setServerTotalCount] = useState<number | null>(null);
	const [tagFilterLoading, setTagFilterLoading] = useState(false);

	// TagPickerDialog state
	const [tagPickerOpen, setTagPickerOpen] = useState(false);
	const [tagPickerAction, setTagPickerAction] = useState<"add" | "remove">(
		"add",
	);

	// Fetch workspace tags once on mount
	useEffect(() => {
		fetch("/api/tags")
			.then((r) => r.json())
			.then(
				(data: {
					tags: Array<{ id: string; label: string; tone: string }>;
				}) => {
					setWorkspaceTags(data.tags ?? []);
				},
			)
			.catch(() => {});
	}, []);

	// Server-side search + filter.
	// Fires whenever the query OR tag filters change.
	// With 13k+ contacts, ALL text search must go server-side — client-side
	// filtering only searches the initial 50-contact page snapshot.
	useEffect(() => {
		const hasSearch = deferredQuery.trim().length > 0;
		const hasTags = activeTagFilters.length > 0;

		if (!hasSearch && !hasTags) {
			// Nothing active — revert to server snapshot (the initial 50).
			// router.refresh() re-runs the server page to pick up mutations.
			setServerTotalCount(null);
			router.refresh();
			return;
		}

		setTagFilterLoading(true);
		const params = new URLSearchParams();
		for (const tag of activeTagFilters) params.append("tag", tag);
		if (hasSearch) params.set("search", deferredQuery.trim());
		// Request enough results to be useful; server caps at 200
		params.set("limit", "200");

		const timer = setTimeout(() => {
			fetch(`/api/contacts?${params.toString()}`)
				.then((r) => r.json())
				.then(
					(data: { contacts: typeof initialContacts; totalCount: number }) => {
						setContacts(data.contacts ?? []);
						setServerTotalCount(data.totalCount ?? null);
					},
				)
				.catch(() => {})
				.finally(() => setTagFilterLoading(false));
		}, 300);

		return () => {
			clearTimeout(timer);
			setTagFilterLoading(false);
		};
	}, [activeTagFilters, deferredQuery, router]);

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
		// When server search is active (query or tags), contacts[] is already
		// server-filtered — only apply the status filter client-side.
		// Never client-side text-search: with 13k+ contacts the initial snapshot
		// is only 50 rows, so client filtering on it silently misses most matches.
		const normalizedQuery = deferredQuery.trim().toLowerCase();
		const serverHandled =
			normalizedQuery.length > 0 || activeTagFilters.length > 0;
		return contacts.filter((contact) => {
			if (statusFilter !== "all" && contact.subscriberStatus !== statusFilter) {
				return false;
			}
			// Server already applied text + tag filters — no further text filtering needed
			if (serverHandled) return true;
			return true;
		});
	}, [deferredQuery, contacts, statusFilter, activeTagFilters]);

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
			// The bulk route refuses more ids than this (400).
			if (ids.length > BULK_CONTACT_IDS_MAX) {
				alert(
					`Select at most ${BULK_CONTACT_IDS_MAX} contacts for a bulk action.`,
				);
				return;
			}

			// Tag actions open a dialog — loading state is managed by handleTagPickerConfirm.
			if (action === "tag-add" || action === "tag-remove") {
				setTagPickerAction(action === "tag-add" ? "add" : "remove");
				setTagPickerOpen(true);
				return;
			}

			setBulkLoading(true);
			try {
				switch (action) {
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
						} else {
							const failure = (await res.json().catch(() => null)) as {
								contactsAdded?: number;
							} | null;
							if (typeof failure?.contactsAdded === "number") {
								alert(
									`Adding to the segment failed part-way: ${failure.contactsAdded} of ${ids.length} contacts are in it. Try again to add the rest.`,
								);
							}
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
							if (res.headers.get("X-Export-Truncated") === "true") {
								alert(
									`Only the first ${res.headers.get("X-Export-Row-Count") ?? ""} contacts (by name) were exported.`,
								);
							}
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

	// Handle tag picker dialog confirmation
	const handleTagPickerConfirm = useCallback(
		async (tagIds: string[], action: "add" | "remove") => {
			const ids = [...selectedContactIds];
			if (ids.length === 0 || tagIds.length === 0) return;
			setBulkLoading(true);
			try {
				const res = await fetch("/api/contacts/bulk", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						action: "tag",
						contactIds: ids,
						tagIds,
						tagAction: action,
					}),
				});
				if (res.ok) {
					const result = (await res.json()) as { contactsAffected: number };
					// Refresh workspace tags in case new ones were created
					fetch("/api/tags")
						.then((r) => r.json())
						.then(
							(data: {
								tags: Array<{ id: string; label: string; tone: string }>;
							}) => {
								setWorkspaceTags(data.tags ?? []);
							},
						)
						.catch(() => {});
					clearSelection();
					// Show feedback via console (no alert)
					console.info(
						`Tags ${action === "add" ? "added to" : "removed from"} ${result.contactsAffected} contacts.`,
					);
				}
			} catch (err) {
				console.error("Tag action failed:", err);
			} finally {
				setBulkLoading(false);
			}
		},
		[selectedContactIds, clearSelection],
	);

	// Select all contacts matching active tag filter (fetch IDs from server)
	const handleSelectAllFromServer = useCallback(async () => {
		if (activeTagFilters.length === 0) return;
		try {
			const params = new URLSearchParams();
			for (const tag of activeTagFilters) params.append("tag", tag);
			const res = await fetch(`/api/contacts/ids?${params.toString()}`);
			if (res.ok) {
				const data = (await res.json()) as { ids: string[] };
				setSelectedContactIds(new Set(data.ids));
			}
		} catch (err) {
			console.error("Select all from server failed:", err);
		}
	}, [activeTagFilters]);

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

	const openInboxForContact = async (contact: Contact) => {
		try {
			const response = await fetch("/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId: contact.id }),
			});
			const body = (await response.json().catch(() => ({}))) as {
				conversation?: { id: string };
			};
			if (!response.ok || !body.conversation?.id) {
				throw new Error("conversation_start_failed");
			}
			router.push(
				`/inbox?conversation=${encodeURIComponent(body.conversation.id)}`,
			);
		} catch (err) {
			console.error("Open inbox for contact failed:", err);
			router.push(`/inbox?contact=${encodeURIComponent(contact.id)}&start=1`);
		}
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

			<TagPickerDialog
				open={tagPickerOpen}
				onClose={() => setTagPickerOpen(false)}
				onConfirm={handleTagPickerConfirm}
				action={tagPickerAction}
			/>

			<div className="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_420px]">
				<div className="flex flex-col gap-6">
					{/* Metrics */}
					<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">
								Total contacts
							</div>
							<div className={`mt-1 ${metricValueClassName}`}>
								{/* Show the real server-side count when no search/filter active */}
								{serverTotalCount ?? totalContactCount ?? contacts.length}
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								Unified contact ledger across inbox, campaigns, and journeys.
							</p>
						</div>
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">Subscribed</div>
							<div className={`mt-1 ${metricValueClassName}`}>
								{Math.round(
									(subscribedCount / Math.max(contacts.length, 1)) * 100,
								)}
								%
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								{subscribedCount} contacts are currently eligible for standard
								sends.
							</p>
						</div>
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">Suppressed</div>
							<div className={`mt-1 ${metricValueClassName}`}>
								{blockedCount}
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								Blocked contacts must stay out of campaign and journey sends.
							</p>
						</div>
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">Average LTV</div>
							<div className={`mt-1 ${metricValueClassName}`}>
								{formatCurrency(averageLifetimeValue)}
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								Useful for deciding escalation and retention playbooks.
							</p>
						</div>
					</div>

					{/* Contact ledger: lifted to PageHeader + plain bordered section. */}
					<section className="flex flex-col gap-4">
						<PageHeader
							className="mb-0"
							title="Contact ledger"
							description="Search, add, edit, and remove contacts. Click a row to inspect. Shift+click to range-select."
							actions={
								<>
									<CsvImportButton onImported={handleImported} />
									<Button onClick={openAddSheet}>
										<PlusIcon />
										Add contact
									</Button>
								</>
							}
						/>
						<div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
							<Input
								className="w-full lg:max-w-sm"
								onChange={(e) => setQuery(e.target.value)}
								placeholder="Search contacts, phones, tags, or IDs"
								value={query}
							/>
							<FilterTabs
								ariaLabel="Subscriber status filter"
								onChange={(value) => setStatusFilter(value as SubscriberFilter)}
								options={subscriberFilters}
								value={statusFilter}
							/>
						</div>

						{/* Tag filter chips */}
						{(activeTagFilters.length > 0 || workspaceTags.length > 0) && (
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-xs text-muted-foreground flex items-center gap-1">
									<TagIcon className="size-3" />
									Tag filter:
								</span>
								{activeTagFilters.map((tag) => (
									<Badge
										key={tag}
										variant="secondary"
										className="flex items-center gap-1 cursor-pointer"
										onClick={() =>
											setActiveTagFilters((prev) =>
												prev.filter((t) => t !== tag),
											)
										}
									>
										{tag}
										<XIcon className="size-3" />
									</Badge>
								))}
								{workspaceTags.length > 0 && (
									<div className="relative">
										<select
											className="text-xs border rounded-md px-2 py-1 bg-background text-foreground cursor-pointer"
											value=""
											onChange={(e) => {
												const label = e.target.value;
												if (label && !activeTagFilters.includes(label)) {
													setActiveTagFilters((prev) => [...prev, label]);
												}
											}}
										>
											<option value="">+ Filter by tag</option>
											{workspaceTags
												.filter((t) => !activeTagFilters.includes(t.label))
												.map((t) => (
													<option key={t.id} value={t.label}>
														{t.label}
													</option>
												))}
										</select>
									</div>
								)}
								{tagFilterLoading && (
									<span className="text-xs text-muted-foreground animate-pulse">
										Searching {(totalContactCount ?? 0).toLocaleString()}{" "}
										contacts…
									</span>
								)}
								{!tagFilterLoading && serverTotalCount !== null && (
									<span className="text-xs text-muted-foreground">
										{filteredContacts.length} of{" "}
										{serverTotalCount.toLocaleString()} results
									</span>
								)}
								{!tagFilterLoading &&
									serverTotalCount === null &&
									(totalContactCount ?? 0) > 50 &&
									!deferredQuery && (
										<span className="text-xs text-muted-foreground">
											Showing 50 of {(totalContactCount ?? 0).toLocaleString()}{" "}
											— type to search all
										</span>
									)}
								{activeTagFilters.length > 0 && (
									<Button
										size="sm"
										variant="ghost"
										className="h-6 text-xs"
										onClick={() => setActiveTagFilters([])}
									>
										Clear filters
									</Button>
								)}
							</div>
						)}

						{/* Select-all banner for server-filtered results */}
						{activeTagFilters.length > 0 &&
							selectedContactIds.size > 0 &&
							serverTotalCount !== null &&
							serverTotalCount > selectedContactIds.size && (
								<div className="flex items-center gap-3 rounded-lg bg-muted/50 px-4 py-2 text-sm">
									<span>
										You have selected <strong>{selectedContactIds.size}</strong>{" "}
										contacts.
									</span>
									<Button
										size="sm"
										variant="link"
										className="h-auto p-0 text-sm"
										onClick={handleSelectAllFromServer}
									>
										Select all {serverTotalCount} contacts matching this filter
									</Button>
								</div>
							)}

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

						<div className="rounded-xl border border-border/70">
							{filteredContacts.length === 0 ? (
								<EmptyState
									icon={ContactRoundIcon}
									title="No contacts match this view"
									description="Clear the search or change the filter to see more, or add a new contact."
									action={{
										label: "Add contact",
										onClick: openAddSheet,
									}}
								/>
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
																{formatPhoneInternational(contact.phoneNumber)}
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
													{formatDateTime_contacts(contact.lastInboundAt)}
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
						</div>
					</section>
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
								<Button
									onClick={() => openInboxForContact(selectedContact)}
									size="sm"
								>
									<MessageSquareIcon data-icon="inline-start" />
									Open inbox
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
										<span>
											{formatPhoneInternational(selectedContact.phoneNumber)}
										</span>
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
									Last inbound:{" "}
									{formatDateTime_contacts(selectedContact.lastInboundAt)}
									<br />
									Last outbound:{" "}
									{formatDateTime_contacts(selectedContact.lastOutboundAt)}
								</div>
							</div>
						) : (
							<EmptyState
								className="min-h-[420px]"
								icon={ContactRoundIcon}
								title="No contact selected"
								description="Pick a contact from the ledger to inspect profile data, subscriber state, and operator notes."
							/>
						)}
					</CardContent>
				</Card>
			</div>
		</>
	);
};
