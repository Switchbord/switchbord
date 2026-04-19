"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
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
import { PencilIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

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
// Field Input — renders the appropriate input for a field type
// ---------------------------------------------------------------------------

type FieldInputProps = {
	definition: ContactFieldDefinition;
	value: string;
	onChange: (value: string) => void;
	disabled?: boolean;
};

const FieldInput = ({
	definition,
	value,
	onChange,
	disabled,
}: FieldInputProps) => {
	switch (definition.field_type) {
		case "select": {
			const choices = definition.options.choices ?? [];
			return (
				<Select value={value || ""} onValueChange={onChange} disabled={disabled}>
					<SelectTrigger disabled={disabled}>
						<SelectValue placeholder="Select…" />
					</SelectTrigger>
					<SelectContent>
						{choices.map((choice) => (
							<SelectItem key={choice} value={choice}>
								{choice}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			);
		}
		case "number":
			return (
				<Input
					type="number"
					value={value}
					onChange={(e) => onChange(e.target.value)}
					disabled={disabled}
					placeholder={`Enter ${definition.name.toLowerCase()}`}
				/>
			);
		case "email":
			return (
				<Input
					type="email"
					value={value}
					onChange={(e) => onChange(e.target.value)}
					disabled={disabled}
					placeholder={`Enter ${definition.name.toLowerCase()}`}
				/>
			);
		case "url":
			return (
				<Input
					type="url"
					value={value}
					onChange={(e) => onChange(e.target.value)}
					disabled={disabled}
					placeholder={`https://`}
				/>
			);
		case "date":
			return (
				<Input
					type="date"
					value={value}
					onChange={(e) => onChange(e.target.value)}
					disabled={disabled}
				/>
			);
		case "text":
		default:
			return (
				<Input
					type="text"
					value={value}
					onChange={(e) => onChange(e.target.value)}
					disabled={disabled}
					placeholder={`Enter ${definition.name.toLowerCase()}`}
				/>
			);
	}
};

// ---------------------------------------------------------------------------
// Contact Custom Fields — display and edit custom field values
// ---------------------------------------------------------------------------

type ContactCustomFieldsProps = {
	contactId: string;
	workspaceId: string;
};

export const ContactCustomFields = ({
	contactId,
	workspaceId: _workspaceId,
}: ContactCustomFieldsProps) => {
	const [definitions, setDefinitions] = useState<ContactFieldDefinition[]>([]);
	const [values, setValues] = useState<Record<string, string>>({});
	const [loading, setLoading] = useState(true);
	const [editing, setEditing] = useState(false);
	const [saving, setSaving] = useState(false);
	const [editValues, setEditValues] = useState<Record<string, string>>({});
	const [errors, setErrors] = useState<Record<string, string>>({});

	// Load definitions and values
	const loadData = useCallback(async () => {
		setLoading(true);
		try {
			const [defRes, valRes] = await Promise.all([
				fetch("/api/contact-fields"),
				fetch(`/api/contacts/${contactId}/custom-fields`),
			]);

			if (defRes.ok) {
				const body = (await defRes.json()) as {
					fields: ContactFieldDefinition[];
				};
				setDefinitions(body.fields);
			}

			if (valRes.ok) {
				const body = (await valRes.json()) as {
					customFields: Record<string, unknown>;
				};
				const stringified: Record<string, string> = {};
				for (const [key, val] of Object.entries(body.customFields)) {
					stringified[key] = val != null ? String(val) : "";
				}
				setValues(stringified);
			}
		} catch (err) {
			console.error("Failed to load custom fields:", err);
		} finally {
			setLoading(false);
		}
	}, [contactId]);

	useEffect(() => {
		void loadData();
	}, [loadData]);

	const startEditing = () => {
		setEditValues({ ...values });
		setErrors({});
		setEditing(true);
	};

	const cancelEditing = () => {
		setEditing(false);
		setErrors({});
	};

	const saveEditing = async () => {
		// Validate required fields
		const newErrors: Record<string, string> = {};
		for (const def of definitions) {
			if (def.is_required && !editValues[def.name]?.trim()) {
				newErrors[def.name] = `${def.name} is required.`;
			}
		}
		if (Object.keys(newErrors).length > 0) {
			setErrors(newErrors);
			return;
		}

		setSaving(true);
		try {
			// Send all changed values
			const changedEntries = Object.entries(editValues).filter(
				([key, val]) => val !== (values[key] ?? ""),
			);

			await Promise.all(
				changedEntries.map(([fieldName, value]) =>
					fetch(`/api/contacts/${contactId}/custom-fields`, {
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ fieldName, value }),
					}),
				),
			);

			setValues({ ...editValues });
			setEditing(false);
		} catch (err) {
			console.error("Failed to save custom fields:", err);
		} finally {
			setSaving(false);
		}
	};

	if (loading) {
		return (
			<div className="text-sm text-muted-foreground">
				Loading custom fields…
			</div>
		);
	}

	if (definitions.length === 0) {
		return null;
	}

	const displayValues = editing ? editValues : values;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between">
				<div className="text-sm font-medium">Custom fields</div>
				{!editing && (
					<Button
						variant="ghost"
						size="icon"
						className="size-8"
						onClick={startEditing}
						aria-label="Edit custom fields"
					>
						<PencilIcon className="size-4" />
					</Button>
				)}
			</div>

			{editing ? (
				<FieldGroup>
					{definitions.map((def) => (
						<Field key={def.id}>
							<FieldLabel>{def.name}</FieldLabel>
							<FieldInput
								definition={def}
								value={editValues[def.name] ?? ""}
								onChange={(val) =>
									setEditValues((prev) => ({
										...prev,
										[def.name]: val,
									}))
								}
								disabled={saving}
							/>
							{errors[def.name] && (
								<FieldError>{errors[def.name]}</FieldError>
							)}
							{def.is_required && (
								<FieldDescription>Required</FieldDescription>
							)}
						</Field>
					))}
					<div className="flex gap-2 pt-2">
						<Button
							variant="outline"
							size="sm"
							onClick={cancelEditing}
							disabled={saving}
						>
							Cancel
						</Button>
						<Button size="sm" onClick={saveEditing} disabled={saving}>
							{saving ? "Saving…" : "Save"}
						</Button>
					</div>
				</FieldGroup>
			) : (
				<div className="grid gap-2">
					{definitions.map((def) => {
						const val = displayValues[def.name];
						return (
							<div
								key={def.id}
								className="flex items-center justify-between gap-2 text-sm"
							>
								<span className="text-muted-foreground">
									{def.name}
								</span>
								{val ? (
									def.field_type === "select" ? (
										<Badge variant="outline">{val}</Badge>
									) : (
										<span className="font-medium">{val}</span>
									)
								) : (
									<span className="text-muted-foreground italic">
										{def.is_required
											? "Required"
											: "Not set"}
									</span>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
};
