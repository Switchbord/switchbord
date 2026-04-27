"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { Switch } from "@repo/design-system/components/ui/switch";
import type { Template } from "@repo/domain";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	GripVerticalIcon,
	SaveIcon,
	Settings2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
	getTemplateDisplayName,
	groupTemplatesByCategory,
	TEMPLATE_CATEGORY_LABELS,
	TEMPLATE_LOCALE_LABELS,
	templateSort,
} from "@/lib/template-organization";
import { TemplateSubnav } from "./template-subnav";

interface TemplateOrganizationWorkspaceProps {
	readonly initialTemplates: Template[];
}

const templatePayload = (templates: readonly Template[]) =>
	templates.map((template, index) => ({
		id: template.id,
		prettyName: template.prettyName ?? "",
		workspaceDisplayOrder: index,
		workspaceHidden: template.workspaceHidden ?? false,
	}));

const reorder = <T,>(items: readonly T[], from: number, to: number): T[] => {
	const next = [...items];
	const [moved] = next.splice(from, 1);
	if (moved === undefined) return next;
	next.splice(to, 0, moved);
	return next;
};

export function TemplateOrganizationWorkspace({
	initialTemplates,
}: TemplateOrganizationWorkspaceProps) {
	const [templates, setTemplates] = useState(() =>
		[...initialTemplates].sort(templateSort),
	);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [savedAt, setSavedAt] = useState<string | null>(null);

	const grouped = useMemo(
		() => groupTemplatesByCategory(templates),
		[templates],
	);
	const visibleCount = templates.filter(
		(template) => !template.workspaceHidden,
	).length;

	const updateTemplate = (id: string, patch: Partial<Template>) => {
		setTemplates((current) =>
			current.map((template) =>
				template.id === id ? { ...template, ...patch } : template,
			),
		);
	};

	const moveTemplate = (id: string, direction: "up" | "down") => {
		setTemplates((current) => {
			const index = current.findIndex((template) => template.id === id);
			if (index === -1) return current;
			const nextIndex = direction === "up" ? index - 1 : index + 1;
			if (nextIndex < 0 || nextIndex >= current.length) return current;
			return reorder(current, index, nextIndex).map((template, order) => ({
				...template,
				workspaceDisplayOrder: order,
			}));
		});
	};

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/templates/organization", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ templates: templatePayload(templates) }),
			});
			const body = (await response.json().catch(() => ({}))) as {
				templates?: Template[];
				error?: string;
				message?: string;
			};
			if (!response.ok) {
				throw new Error(
					body.message ?? body.error ?? "Unable to save template organization",
				);
			}
			setTemplates([...(body.templates ?? templates)].sort(templateSort));
			setSavedAt(new Date().toISOString());
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
			<TemplateSubnav />

			<Card className="border-border/70">
				<CardHeader className="gap-2">
					<div className="flex flex-wrap items-start justify-between gap-4">
						<div className="space-y-2">
							<div className="flex items-center gap-2">
								<Settings2Icon className="size-5 text-muted-foreground" />
								<CardTitle className="text-base font-semibold tracking-tight">
									Workspace template menu
								</CardTitle>
							</div>
							<CardDescription>
								Set operator-facing names, hide templates from the inbox picker,
								and arrange the menu order. Drag-and-drop will use this same
								ordering contract; arrow controls ship the capability without a
								new dependency.
							</CardDescription>
						</div>
						<div className="flex items-center gap-2">
							<Badge variant="outline">{visibleCount} visible</Badge>
							<Button disabled={saving} onClick={() => void save()}>
								<SaveIcon className="size-4" />
								{saving ? "Saving…" : "Save organization"}
							</Button>
						</div>
					</div>
					{error ? <p className="text-sm text-destructive">{error}</p> : null}
					{savedAt ? (
						<p className="text-xs text-muted-foreground">
							Saved {new Date(savedAt).toISOString().slice(11, 16)} UTC
						</p>
					) : null}
				</CardHeader>
			</Card>

			{grouped.map(({ category, templates: groupTemplates }) => (
				<Card className="border-border/70" key={category}>
					<CardHeader>
						<CardTitle className="text-base font-semibold tracking-tight">
							{TEMPLATE_CATEGORY_LABELS[category]}
						</CardTitle>
						<CardDescription>
							{groupTemplates.length} template
							{groupTemplates.length === 1 ? "" : "s"}
							in this category. Italian variants remain first in the inbox
							picker.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-3">
						{groupTemplates.map((template) => {
							const globalIndex = templates.findIndex(
								(item) => item.id === template.id,
							);
							return (
								<div
									className="rounded-xl border border-border/70 p-4"
									key={template.id}
								>
									<div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto]">
										<FieldGroup>
											<Field>
												<FieldLabel htmlFor={`pretty-${template.id}`}>
													Pretty name
												</FieldLabel>
												<Input
													id={`pretty-${template.id}`}
													onChange={(event) =>
														updateTemplate(template.id, {
															prettyName: event.target.value,
														})
													}
													placeholder={getTemplateDisplayName({
														...template,
														prettyName: null,
													})}
													value={template.prettyName ?? ""}
												/>
												<FieldDescription>
													Meta slug:{" "}
													<span className="font-mono">{template.name}</span> ·{" "}
													{TEMPLATE_LOCALE_LABELS[template.locale] ??
														template.locale}
												</FieldDescription>
											</Field>
										</FieldGroup>
										<div className="flex flex-wrap items-center gap-2 lg:justify-end">
											<Button
												aria-label={`Move ${getTemplateDisplayName(template)} up`}
												disabled={globalIndex <= 0}
												onClick={() => moveTemplate(template.id, "up")}
												size="icon"
												variant="outline"
											>
												<ArrowUpIcon className="size-4" />
											</Button>
											<Button
												aria-label={`Move ${getTemplateDisplayName(template)} down`}
												disabled={
													globalIndex === -1 ||
													globalIndex >= templates.length - 1
												}
												onClick={() => moveTemplate(template.id, "down")}
												size="icon"
												variant="outline"
											>
												<ArrowDownIcon className="size-4" />
											</Button>
											<div className="flex items-center gap-2 rounded-md border border-border/70 px-3 py-2">
												<GripVerticalIcon className="size-4 text-muted-foreground" />
												<span className="text-xs text-muted-foreground">
													Order {globalIndex + 1}
												</span>
											</div>
											<div className="flex items-center gap-2 rounded-md border border-border/70 px-3 py-2">
												<Switch
													aria-label={`Show ${getTemplateDisplayName(template)} in inbox`}
													checked={!(template.workspaceHidden ?? false)}
													onCheckedChange={(checked) =>
														updateTemplate(template.id, {
															workspaceHidden: !checked,
														})
													}
												/>
												<span className="text-xs text-muted-foreground">
													Inbox
												</span>
											</div>
										</div>
									</div>
								</div>
							);
						})}
					</CardContent>
				</Card>
			))}
		</div>
	);
}
