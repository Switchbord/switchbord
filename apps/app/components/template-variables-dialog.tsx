"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import type { Template } from "@repo/domain";
import type { TemplateComponent } from "@repo/whatsapp";
import { useState } from "react";
import { WhatsAppTemplatePreview } from "./whatsapp-template-preview";

export interface TemplateVariablesDialogProps {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly template: Template;
	readonly onConfirm: (opts: {
		body: string;
		templateComponents: TemplateComponent[];
		templateLocale: string;
	}) => void;
	readonly isSending: boolean;
}

// Derive variables directly from components (overrides stale DB .variables column)
function extractVariablesFromComponents(
	components: readonly Record<string, unknown>[] | undefined,
): string[] {
	if (!components || components.length === 0) return [];
	const seen = new Set<string>();
	const result: string[] = [];
	for (const comp of components) {
		const text = typeof comp.text === "string" ? comp.text : "";
		const matches = text.match(/\{\{(\d+)\}\}/g) ?? [];
		for (const m of matches) {
			if (!seen.has(m)) {
				seen.add(m);
				result.push(m);
			}
		}
	}
	// Sort numerically: {{1}} < {{2}} < {{3}}
	return result.sort((a, b) => {
		const na = parseInt(a.replace(/[{}]/g, ""), 10);
		const nb = parseInt(b.replace(/[{}]/g, ""), 10);
		return na - nb;
	});
}

function buildRenderedBody(
	preview: string,
	vars: string[],
	values: string[],
): string {
	let result = preview;
	vars.forEach((v, i) => {
		// v is like "{{1}}"
		result = result.replaceAll(v, values[i] ?? "");
	});
	// Also handle [var_N] placeholders that extractPreviewFromComponents generates
	result = result.replace(
		/\[var_(\d+)\]/g,
		(_, n) => values[parseInt(n, 10) - 1] ?? "",
	);
	return result;
}

function buildSampleValues(
	vars: string[],
	values: string[],
): Record<string, string> {
	const result: Record<string, string> = {};
	vars.forEach((v, i) => {
		result[v] = values[i] ?? "";
		// Also map numeric key for legacy usage
		const num = v.replace(/[{}]/g, "");
		result[num] = values[i] ?? "";
	});
	return result;
}

export function TemplateVariablesDialog({
	open,
	onOpenChange,
	template,
	onConfirm,
	isSending,
}: TemplateVariablesDialogProps) {
	// Use components-derived variables (accurate) falling back to DB column
	const effectiveVariables = extractVariablesFromComponents(
		template.components as readonly Record<string, unknown>[] | undefined,
	);
	const vars =
		effectiveVariables.length > 0
			? effectiveVariables
			: template.variables.map((v) => `{{${v}}}`);

	const hasVariables = vars.length > 0;
	const [values, setValues] = useState<string[]>(() =>
		Array(vars.length).fill(""),
	);

	// Reset values when template changes
	const [lastTemplateId, setLastTemplateId] = useState(template.id);
	if (template.id !== lastTemplateId) {
		setLastTemplateId(template.id);
		setValues(Array(vars.length).fill(""));
	}

	const allFilled = !hasVariables || values.every((v) => v.trim().length > 0);

	const renderedBody = buildRenderedBody(template.preview, vars, values);

	const sampleValues = buildSampleValues(vars, values);

	const hasComponents =
		Array.isArray(template.components) && template.components.length > 0;

	function handleConfirm() {
		const bodyComponents: TemplateComponent[] = hasVariables
			? [
					{
						type: "body",
						parameters: vars.map((_, i) => ({
							type: "text" as const,
							text: values[i] ?? "",
						})),
					},
				]
			: [];

		onConfirm({
			body: renderedBody,
			templateComponents: bodyComponents,
			templateLocale: template.locale,
		});
	}

	function handleValueChange(index: number, val: string) {
		setValues((prev) => {
			const next = [...prev];
			next[index] = val;
			return next;
		});
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className={
					hasVariables ? "max-w-2xl" : "max-w-md"
				}
			>
				<DialogHeader>
					<DialogTitle>Fill in template variables</DialogTitle>
					<p className="text-xs text-muted-foreground mt-0.5">
						{template.name} &middot; {template.locale}
					</p>
				</DialogHeader>

				{hasVariables ? (
					<div className="grid grid-cols-2 gap-6 py-2">
						{/* Left: variable inputs */}
						<div className="flex flex-col gap-4">
							{vars.map((variable, i) => {
								return (
									<div key={variable} className="flex flex-col gap-1.5">
										<Label className="text-sm">Variable {variable}</Label>
										<Input
											placeholder={`Enter value for ${variable}`}
											value={values[i] ?? ""}
											onChange={(e) => handleValueChange(i, e.target.value)}
											disabled={isSending}
										/>
									</div>
								);
							})}
						</div>

						{/* Right: preview */}
						<div className="bg-muted/40 rounded-xl p-4 flex flex-col gap-2">
							<p className="text-xs text-muted-foreground font-medium uppercase tracking-wide mb-1">
								Preview
							</p>
							{hasComponents ? (
								<WhatsAppTemplatePreview
									components={
										template.components as Parameters<
											typeof WhatsAppTemplatePreview
										>[0]["components"]
									}
									sampleValues={sampleValues}
									frame="bubble-only"
									scale={0.9}
								/>
							) : (
								<div className="rounded-lg border border-border/70 bg-background p-3 text-sm leading-relaxed whitespace-pre-wrap break-words">
									{renderedBody || (
										<span className="text-muted-foreground italic">
											Preview will appear here
										</span>
									)}
								</div>
							)}
						</div>
					</div>
				) : (
					/* No variables: single-column layout */
					<div className="py-2 flex flex-col gap-4">
						<p className="text-sm text-muted-foreground">
							This template has no variables — it will be sent as-is.
						</p>
						<div className="bg-muted/40 rounded-xl p-4">
							{hasComponents ? (
								<WhatsAppTemplatePreview
									components={
										template.components as Parameters<
											typeof WhatsAppTemplatePreview
										>[0]["components"]
									}
									frame="bubble-only"
									scale={0.9}
								/>
							) : (
								<div className="rounded-lg border border-border/70 bg-background p-3 text-sm leading-relaxed whitespace-pre-wrap break-words">
									{template.preview || (
										<span className="text-muted-foreground italic">
											No preview available
										</span>
									)}
								</div>
							)}
						</div>
					</div>
				)}

				<DialogFooter>
					<Button
						variant="outline"
						type="button"
						onClick={() => onOpenChange(false)}
						disabled={isSending}
					>
						Cancel
					</Button>
					<Button
						type="button"
						onClick={handleConfirm}
						disabled={!allFilled || isSending}
						className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2"
					>
						{isSending ? "Sending..." : "Send template"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
