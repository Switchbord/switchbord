"use client";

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
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import {
	GripVerticalIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useState } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ContactFieldType = "text" | "number" | "email" | "url" | "date" | "select";

interface ContactFieldDefinition {
	id: string;
	workspace_id: string;
	name: string;
	field_type: ContactFieldType;
	options: { choices?: string[] };
	is_required: boolean;
	sort_order: number;
	created_at: string;
}

// ---------------------------------------------------------------------------
// Add/Edit Field Dialog
// ---------------------------------------------------------------------------

type FieldDialogMode = "add" | "edit";

type FieldFormData = {
	name: string;
	field_type: ContactFieldType;
	choices: string; // comma-separated
	is_required: boolean;
};

const FIELD_TYPES: { value: ContactFieldType; label: string }[] = [
	{ value: "text", label: "Text" },
	{ value: "number", label: "Number" },
	{ value: "email", label: "Email" },
	{ value: "url", label: "URL" },
	{ value: "date", label: "Date" },
	{ value: "select", label: "Select (dropdown)" },
];

type FieldDialogProps = {
	open: boolean;
	mode: FieldDialogMode;
	initial?: ContactFieldDefinition | null;
	onClose: () => void;
	onSaved: (field: ContactFieldDefinition) => void;
};

const FieldDialog = ({
	open,
	mode,
	initial,
	onClose,
	onSaved,
}: FieldDialogProps) => {
	const [form, setForm] = useState<FieldFormData>(() =>
		initial
			? {
					name: initial.name,
					field_type: initial.field_type,
					choices: initial.options.choices?.join(", ") ?? "",
					is_required: initial.is_required,
				}
			: {
					name: "",
					field_type: "text",
					choices: "",
					is_required: false,
				},
	);
	const [saving, setSaving] = useState(false);
	const [errors, setErrors] = useState<Partial<{ name: string; choices: string }>>({});

	// Reset form when dialog opens
	const prevOpenRef = { current: open };
	if (prevOpenRef.current !== open && open) {
		setForm(
			initial
				? {
						name: initial.name,
						field_type: initial.field_type,
						choices: initial.options.choices?.join(", ") ?? "",
						is_required: initial.is_required,
					}
				: {
						name: "",
						field_type: "text",
						choices: "",
						is_required: false,
					},
		);
		setErrors({});
	}

	const validate = (): boolean => {
		const next: Partial<{ name: string; choices: string }> = {};
		if (!form.name.trim()) {
			next.name = "Field name is required.";
		}
		if (form.field_type === "select" && !form.choices.trim()) {
			next.choices = "At least one choice is required for select fields.";
		}
		setErrors(next);
		return Object.keys(next).length === 0;
	};

	const handleSubmit = async () => {
		if (!validate()) return;
		setSaving(true);
		try {
			const options =
				form.field_type === "select"
					? {
							choices: form.choices
								.split(",")
								.map((c) => c.trim())
								.filter(Boolean),
						}
					: {};

			let res: Response;
			if (mode === "add") {
				res = await fetch("/api/contact-fields", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						name: form.name.trim(),
						field_type: form.field_type,
						options,
						is_required: form.is_required,
					}),
				});
			} else {
				res = await fetch("/api/contact-fields", {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						fieldId: initial!.id,
						name: form.name.trim(),
						field_type: form.field_type,
						options,
						is_required: form.is_required,
					}),
				});
			}

			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as {
					error?: string;
				};
				if (body.error === "field_name_exists") {
					setErrors({ name: "A field with this name already exists." });
				} else {
					setErrors({
						name: `Save failed: ${body.error ?? "unknown error"}`,
					});
				}
				return;
			}

			const body = (await res.json()) as { field: ContactFieldDefinition };
			onSaved(body.field);
			onClose();
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(v) => !v && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>
						{mode === "add" ? "Add custom field" : "Edit custom field"}
					</DialogTitle>
					<DialogDescription>
						{mode === "add"
							? "Define a new custom field for contacts in this workspace."
							: "Update the custom field definition."}
					</DialogDescription>
				</DialogHeader>

				<div className="mt-4 flex flex-col gap-4">
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="field-name">Field name</FieldLabel>
							<Input
								id="field-name"
								placeholder="e.g. Company, Tier, Source"
								value={form.name}
								onChange={(e) =>
									setForm((f) => ({ ...f, name: e.target.value }))
								}
								disabled={saving}
							/>
							{errors.name && <FieldError>{errors.name}</FieldError>}
						</Field>

						<Field>
							<FieldLabel htmlFor="field-type">Field type</FieldLabel>
							<Select
								value={form.field_type}
								onValueChange={(value) =>
									setForm((f) => ({
										...f,
										field_type: value as ContactFieldType,
									}))
								}
							>
								<SelectTrigger id="field-type" disabled={saving}>
									<SelectValue placeholder="Select type" />
								</SelectTrigger>
								<SelectContent>
									{FIELD_TYPES.map((ft) => (
										<SelectItem key={ft.value} value={ft.value}>
											{ft.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</Field>

						{form.field_type === "select" && (
							<Field>
								<FieldLabel htmlFor="field-choices">
									Choices (comma-separated)
								</FieldLabel>
								<Input
									id="field-choices"
									placeholder="Free, Pro, Enterprise"
									value={form.choices}
									onChange={(e) =>
										setForm((f) => ({
											...f,
											choices: e.target.value,
										}))
									}
									disabled={saving}
								/>
								<FieldDescription>
									Separate each option with a comma.
								</FieldDescription>
								{errors.choices && (
									<FieldError>{errors.choices}</FieldError>
								)}
							</Field>
						)}

						<Field>
							<div className="flex items-center gap-2">
								<Checkbox
									id="field-required"
									checked={form.is_required}
									onCheckedChange={(checked) =>
										setForm((f) => ({
											...f,
											is_required: checked === true,
										}))
									}
									disabled={saving}
								/>
								<label
									htmlFor="field-required"
									className="text-sm font-medium leading-none"
								>
									Required field
								</label>
							</div>
							<FieldDescription>
								Contacts must have a value for this field.
							</FieldDescription>
						</Field>
					</FieldGroup>
				</div>

				<DialogFooter className="mt-4">
					<Button variant="outline" onClick={onClose} disabled={saving}>
						Cancel
					</Button>
					<Button onClick={handleSubmit} disabled={saving}>
						{saving
							? "Saving…"
							: mode === "add"
								? "Add field"
								: "Save changes"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

// ---------------------------------------------------------------------------
// Custom Fields Manager
// ---------------------------------------------------------------------------

type CustomFieldsManagerProps = {
	workspaceId: string;
};

export const CustomFieldsManager = ({
	workspaceId: _workspaceId,
}: CustomFieldsManagerProps) => {
	const [fields, setFields] = useState<ContactFieldDefinition[]>([]);
	const [loading, setLoading] = useState(true);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [dialogMode, setDialogMode] = useState<FieldDialogMode>("add");
	const [editingField, setEditingField] =
		useState<ContactFieldDefinition | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);

	// Load field definitions on mount
	const loadFields = useCallback(async () => {
		setLoading(true);
		try {
			const res = await fetch("/api/contact-fields");
			if (res.ok) {
				const body = (await res.json()) as {
					fields: ContactFieldDefinition[];
				};
				setFields(body.fields);
			}
		} catch (err) {
			console.error("Failed to load field definitions:", err);
		} finally {
			setLoading(false);
		}
	}, []);

	// Load on mount
	if (loading && fields.length === 0) {
		void loadFields();
	}

	const handleAdd = () => {
		setDialogMode("add");
		setEditingField(null);
		setDialogOpen(true);
	};

	const handleEdit = (field: ContactFieldDefinition) => {
		setDialogMode("edit");
		setEditingField(field);
		setDialogOpen(true);
	};

	const handleDelete = async (fieldId: string) => {
		setDeleting(fieldId);
		try {
			const res = await fetch("/api/contact-fields", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ fieldId }),
			});
			if (res.ok) {
				setFields((prev) => prev.filter((f) => f.id !== fieldId));
			}
		} catch (err) {
			console.error("Failed to delete field:", err);
		} finally {
			setDeleting(null);
		}
	};

	const handleReorder = async (fieldId: string, direction: "up" | "down") => {
		const idx = fields.findIndex((f) => f.id === fieldId);
		if (idx < 0) return;

		const swapIdx = direction === "up" ? idx - 1 : idx + 1;
		if (swapIdx < 0 || swapIdx >= fields.length) return;

		// Swap in local state optimistically
		const next = [...fields];
		const temp = next[idx];
		next[idx] = next[swapIdx];
		next[swapIdx] = temp;

		// Update sort_order values
		const updated = next.map((f, i) => ({ ...f, sort_order: i }));
		setFields(updated);

		// Persist new sort_order for both swapped fields
		try {
			await Promise.all([
				fetch("/api/contact-fields", {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						fieldId: updated[idx].id,
						sort_order: updated[idx].sort_order,
					}),
				}),
				fetch("/api/contact-fields", {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						fieldId: updated[swapIdx].id,
						sort_order: updated[swapIdx].sort_order,
					}),
				}),
			]);
		} catch (err) {
			console.error("Failed to reorder field:", err);
		}
	};

	const handleFieldSaved = (field: ContactFieldDefinition) => {
		setFields((prev) => {
			const idx = prev.findIndex((f) => f.id === field.id);
			if (idx >= 0) {
				const next = [...prev];
				next[idx] = field;
				return next;
			}
			return [...prev, field];
		});
	};

	const fieldTypeLabel = (type: ContactFieldType) => {
		return FIELD_TYPES.find((ft) => ft.value === type)?.label ?? type;
	};

	return (
		<>
			<FieldDialog
				open={dialogOpen}
				mode={dialogMode}
				initial={editingField}
				onClose={() => setDialogOpen(false)}
				onSaved={handleFieldSaved}
			/>

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<div className="flex items-start justify-between">
						<div className="flex flex-col gap-1">
							<CardTitle>Custom fields</CardTitle>
							<CardDescription>
								Define custom fields like Company, Tier, or Source
								for contacts in this workspace.
							</CardDescription>
						</div>
						<Button onClick={handleAdd} size="sm">
							<PlusIcon />
							Add field
						</Button>
					</div>
				</CardHeader>
				<CardContent>
					{loading ? (
						<div className="py-8 text-center text-sm text-muted-foreground">
							Loading field definitions…
						</div>
					) : fields.length === 0 ? (
						<div className="py-8 text-center text-sm text-muted-foreground">
							No custom fields defined yet. Add one to get started.
						</div>
					) : (
						<div className="flex flex-col gap-2">
							{fields.map((field, index) => (
								<div
									key={field.id}
									className="flex items-center gap-3 rounded-lg border border-border/70 p-3"
								>
									<GripVerticalIcon className="size-4 text-muted-foreground" />
									<div className="flex-1">
										<div className="font-medium">
											{field.name}
										</div>
										<div className="text-xs text-muted-foreground">
											{fieldTypeLabel(field.field_type)}
											{field.is_required && (
												<span className="ml-2 font-medium text-destructive">
													Required
												</span>
											)}
											{field.field_type === "select" &&
												field.options.choices && (
													<span className="ml-2">
														Options:{" "}
														{field.options.choices.join(
															", ",
														)}
													</span>
												)}
										</div>
									</div>
									<div className="flex items-center gap-1">
										<Button
											variant="ghost"
											size="icon"
											className="size-8"
											disabled={index === 0}
											onClick={() =>
												handleReorder(field.id, "up")
											}
											aria-label="Move up"
										>
											↑
										</Button>
										<Button
											variant="ghost"
											size="icon"
											className="size-8"
											disabled={
												index === fields.length - 1
											}
											onClick={() =>
												handleReorder(field.id, "down")
											}
											aria-label="Move down"
										>
											↓
										</Button>
										<Button
											variant="ghost"
											size="icon"
											className="size-8"
											onClick={() => handleEdit(field)}
											aria-label="Edit field"
										>
											<PencilIcon className="size-4" />
										</Button>
										<Button
											variant="ghost"
											size="icon"
											className="size-8 text-destructive hover:text-destructive"
											onClick={() =>
												handleDelete(field.id)
											}
											disabled={deleting === field.id}
											aria-label="Delete field"
										>
											<Trash2Icon className="size-4" />
										</Button>
									</div>
								</div>
							))}
						</div>
					)}
				</CardContent>
			</Card>
		</>
	);
};
