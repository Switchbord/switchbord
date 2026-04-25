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
	}) => void;
	readonly isSending: boolean;
}

function buildRenderedBody(preview: string, values: string[]): string {
	return preview
		.replace(/\[var_(\d+)\]/g, (_, n) => values[parseInt(n, 10) - 1] ?? "")
		.replace(/\{\{(\d+)\}\}/g, (_, n) => values[parseInt(n, 10) - 1] ?? "");
}

function buildSampleValues(
	values: string[],
): Record<string, string> {
	const result: Record<string, string> = {};
	values.forEach((val, i) => {
		result[`{{${i + 1}}}`] = val;
		result[String(i + 1)] = val;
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
	const hasVariables = template.variables.length > 0;
	const [values, setValues] = useState<string[]>(() =>
		Array(template.variables.length).fill(""),
	);

	// Reset values when template changes
	const [lastTemplateId, setLastTemplateId] = useState(template.id);
	if (template.id !== lastTemplateId) {
		setLastTemplateId(template.id);
		setValues(Array(template.variables.length).fill(""));
	}

	const allFilled = !hasVariables || values.every((v) => v.trim().length > 0);

	const renderedBody = buildRenderedBody(template.preview, values);

	const sampleValues = buildSampleValues(values);

	const hasComponents =
		Array.isArray(template.components) && template.components.length > 0;

	function handleConfirm() {
		const bodyComponents: TemplateComponent[] =
			hasVariables
				? [
						{
							type: "body",
							parameters: values.map((val) => ({
								type: "text" as const,
								text: val,
							})),
						},
					]
				: [];

		onConfirm({
			body: renderedBody,
			templateComponents: bodyComponents,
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
							{template.variables.map((variable, i) => {
								const num = variable.match(/\d+/)?.[0] ?? String(i + 1);
								return (
									<div key={variable} className="flex flex-col gap-1.5">
										<Label className="text-sm">Variable {num}</Label>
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
