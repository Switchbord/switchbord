"use client";

import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
import type {
	RichTemplate,
	TemplateButton,
	TemplateButtonType,
	TemplateHeader,
	TemplateHeaderFormat,
	TemplateValidationIssue,
} from "@repo/domain";
import {
	BODY_TEXT_MAX,
	BUTTON_TEXT_MAX,
	createEmptyRichTemplate,
	extractVariableIndices,
	FOOTER_TEXT_MAX,
	HEADER_TEXT_MAX,
	MAX_BUTTONS,
	validateRichTemplate,
} from "@repo/domain";
import {
	FileTextIcon,
	ImageIcon,
	InfoIcon,
	PlusIcon,
	Trash2Icon,
	VideoIcon,
} from "lucide-react";
import {
	type ChangeEvent,
	type ReactNode,
	useCallback,
	useMemo,
	useRef,
	useState,
} from "react";
import { suggestCategory } from "./templates/suggest-category";
import { TemplateHelpCard } from "./templates/template-help-card";
import { WhatsAppTemplatePreview } from "./whatsapp-template-preview";

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface TemplateBuilderProps {
	/** Initial template data (for editing). */
	initialTemplate?: RichTemplate;
	/** Called on every change with the latest template state. */
	onChange?: (template: RichTemplate) => void;
}

// ---------------------------------------------------------------------------
// Header format icons
// ---------------------------------------------------------------------------

const FORMAT_ICONS: Record<TemplateHeaderFormat, ReactNode> = {
	TEXT: null,
	IMAGE: <ImageIcon className="size-4 text-muted-foreground" />,
	VIDEO: <VideoIcon className="size-4 text-muted-foreground" />,
	DOCUMENT: <FileTextIcon className="size-4 text-muted-foreground" />,
};

// ---------------------------------------------------------------------------
// Tooltip copy
// ---------------------------------------------------------------------------

const HINT_NAME =
	"Lowercase letters, numbers, and underscores only. Must start with a letter. Up to 512 characters. Must be unique per workspace.";
const HINT_LOCALE =
	"Each language is a separate template in Meta. Submit the same template name once per language you want to support.";
const HINT_BODY =
	"Use {{1}}, {{2}}, {{3}} for variables. Don’t start or end the message with a variable. Don’t place two variables adjacent with only punctuation between them.";
const HINT_EXAMPLES =
	"Use meaningful sample values (names, places). Meta rejects examples that are just numbers or symbols.";
const HINT_BUTTONS =
	"Max 3 Quick Reply, 2 URL, 1 Phone. Button text under 25 characters. Marketing templates should include an Unsubscribe option.";
const CATEGORY_HINTS: Record<RichTemplate["category"], string> = {
	UTILITY:
		"For transactional messages: confirmations, reminders, updates. Lower per-message cost.",
	MARKETING:
		"For promotional content. Requires opt-out. Higher per-message cost. Subject to stricter review.",
	AUTHENTICATION:
		"For one-time passwords and security codes only. Specific structure required.",
};

// ---------------------------------------------------------------------------
// Field hint — inline info icon with tooltip
// ---------------------------------------------------------------------------

function FieldHint({ text }: { text: string }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<button
					aria-label="More info"
					className="inline-flex size-4 items-center justify-center text-muted-foreground hover:text-foreground"
					tabIndex={-1}
					type="button"
				>
					<InfoIcon className="size-3.5" />
				</button>
			</TooltipTrigger>
			<TooltipContent className="max-w-xs" side="top">
				{text}
			</TooltipContent>
		</Tooltip>
	);
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function TemplateBuilder({
	initialTemplate,
	onChange,
}: TemplateBuilderProps) {
	const [template, setTemplate] = useState<RichTemplate>(
		initialTemplate ?? createEmptyRichTemplate(),
	);
	const [variableValues, setVariableValues] = useState<Record<string, string>>(
		{},
	);
	const [suggestionDismissed, setSuggestionDismissed] = useState(false);
	const bodyRef = useRef<HTMLTextAreaElement>(null);

	const update = useCallback(
		(patch: Partial<RichTemplate>) => {
			setTemplate((prev) => {
				const next = { ...prev, ...patch };
				onChange?.(next);
				return next;
			});
		},
		[onChange],
	);

	// --- Validation ---
	const issues = useMemo(() => validateRichTemplate(template), [template]);
	const issuesByField = useMemo(() => {
		const map: Record<string, TemplateValidationIssue[]> = {};
		for (const issue of issues) {
			// biome-ignore lint/suspicious/noAssignInExpressions: intentional grouping assignment
			(map[issue.field] ??= []).push(issue);
		}
		return map;
	}, [issues]);

	// --- Variable detection (for preview + variable panel) ---
	const allVariables = useMemo(() => {
		const indices = new Set<string>();
		// Body
		for (const v of extractVariableIndices(template.body.text)) indices.add(v);
		// Header text
		if (template.header?.format === "TEXT" && template.header.text) {
			for (const v of extractVariableIndices(template.header.text))
				indices.add(v);
		}
		return [...indices].sort(
			(a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10),
		);
	}, [template.body.text, template.header?.format, template.header?.text]);

	// --- Convert RichTemplate → WaComponent-like array for preview ---
	const previewComponents = useMemo(() => {
		const comps: Array<{
			type: "HEADER" | "BODY" | "FOOTER" | "BUTTONS";
			format?: "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
			text?: string;
			buttons?: Array<{ type: string; text: string; url?: string }>;
		}> = [];

		if (template.header) {
			if (template.header.format === "TEXT") {
				comps.push({
					type: "HEADER",
					format: "TEXT",
					text: template.header.text ?? "",
				});
			} else {
				comps.push({
					type: "HEADER",
					format: template.header.format,
				});
			}
		}

		comps.push({ type: "BODY", text: template.body.text });

		if (template.footer) {
			comps.push({ type: "FOOTER", text: template.footer.text });
		}

		if (template.buttons && template.buttons.length > 0) {
			comps.push({
				type: "BUTTONS",
				buttons: template.buttons.map((b) => ({
					type: b.type,
					text: b.text,
					url: b.type === "URL" ? b.url : undefined,
				})),
			});
		}

		return comps;
	}, [template]);

	// --- Variable insertion ---
	const insertVariable = useCallback(() => {
		const el = bodyRef.current;
		const current = template.body.text;
		const existingCount = (current.match(/\{\{\d+\}\}/g) ?? []).length;
		const nextIndex = existingCount + 1;
		const token = `{{${nextIndex}}}`;
		const start = el?.selectionStart ?? current.length;
		const end = el?.selectionEnd ?? current.length;
		const next = current.slice(0, start) + token + current.slice(end);
		update({ body: { ...template.body, text: next } });
		requestAnimationFrame(() => {
			if (el) {
				el.focus();
				const pos = start + token.length;
				el.setSelectionRange(pos, pos);
			}
		});
	}, [template.body, update]);

	// --- Header handler ---
	const handleHeaderFormatChange = useCallback(
		(format: TemplateHeaderFormat) => {
			const header: TemplateHeader = { format };
			if (format === "TEXT") {
				header.text = template.header?.text ?? "";
				header.example = template.header?.example;
			}
			update({ header });
		},
		[template.header, update],
	);

	// --- Button handlers ---
	const addButton = useCallback(
		(type: TemplateButtonType) => {
			if ((template.buttons ?? []).length >= MAX_BUTTONS) return;
			const btn: TemplateButton = { type, text: "" };
			if (type === "URL") btn.url = "";
			if (type === "PHONE_NUMBER") btn.phone = "";
			update({ buttons: [...(template.buttons ?? []), btn] });
		},
		[template.buttons, update],
	);

	const removeButton = useCallback(
		(idx: number) => {
			const next = (template.buttons ?? []).filter((_, i) => i !== idx);
			update({ buttons: next.length > 0 ? next : undefined });
		},
		[template.buttons, update],
	);

	const updateButton = useCallback(
		(idx: number, patch: Partial<TemplateButton>) => {
			const buttons = [...(template.buttons ?? [])];
			buttons[idx] = { ...buttons[idx], ...patch };
			update({ buttons });
		},
		[template.buttons, update],
	);

	// --- Helpers ---
	const headerVarCount =
		template.header?.format === "TEXT"
			? (template.header.text?.match(/\{\{\d+\}\}/g) ?? []).length
			: 0;
	const bodyVarCount = (template.body.text.match(/\{\{\d+\}\}/g) ?? []).length;
	const buttonCount = template.buttons?.length ?? 0;

	// Ordered list of positional variable numbers referenced in the body —
	// e.g. "{{1}} ... {{3}}" → [1, 3]. Drives the example-value chip row.
	const bodyVariableNumbers = useMemo(() => {
		const set = new Set<number>();
		for (const m of template.body.text.matchAll(/\{\{(\d+)\}\}/g)) {
			set.add(Number.parseInt(m[1], 10));
		}
		return [...set].sort((a, b) => a - b);
	}, [template.body.text]);

	// Update a single body example value, keyed by positional index ("1", "2", …).
	// Persisted onto `template.body.examples` so it round-trips through the
	// RichTemplate → Meta Cloud API mapper as `example.body_text[0]`.
	const updateBodyExample = useCallback(
		(n: number, value: string) => {
			const prev = template.body.examples ?? {};
			update({
				body: {
					...template.body,
					examples: { ...prev, [String(n)]: value },
				},
			});
		},
		[template.body, update],
	);

	return (
		<div className="flex h-full gap-0 overflow-hidden">
			{/* Left pane: Builder form */}
			<div className="flex flex-col w-1/2 border-r">
				<div className="flex items-center justify-between px-4 py-2 border-b bg-muted/30">
					<span className="text-sm font-medium">Template Builder</span>
					{issues.length > 0 && (
						<span className="text-xs text-destructive">
							{issues.length} issue(s)
						</span>
					)}
				</div>
				<div className="flex-1 overflow-y-auto p-4 space-y-6">
					<TemplateHelpCard />
					{/* === Category auto-suggest banner === */}
					{(() => {
						const suggested = suggestCategory(template.body.text);
						const hasBody = template.body.text.trim().length > 0;
						if (
							!hasBody ||
							suggestionDismissed ||
							suggested === template.category
						) {
							return null;
						}
						return (
							<Alert>
								<InfoIcon />
								<AlertTitle>This looks like a {suggested} template.</AlertTitle>
								<AlertDescription>
									<p>
										Meta may re-categorise it if you submit as{" "}
										{template.category}, which can affect pricing and review
										time.
									</p>
									<div className="flex gap-2 pt-1">
										<Button
											onClick={() =>
												update({
													category: suggested as RichTemplate["category"],
												})
											}
											size="sm"
											type="button"
											variant="default"
										>
											Change to {suggested}
										</Button>
										<Button
											onClick={() => setSuggestionDismissed(true)}
											size="sm"
											type="button"
											variant="outline"
										>
											Keep as-is
										</Button>
									</div>
								</AlertDescription>
							</Alert>
						);
					})()}
					{/* === Name / Language / Category === */}
					<div className="grid gap-3 sm:grid-cols-3">
						<div className="space-y-1">
							<div className="flex items-center gap-1">
								<Label className="text-xs" htmlFor="tpl-name">
									Name
								</Label>
								<FieldHint text={HINT_NAME} />
							</div>
							<Input
								className="h-8 font-mono text-sm"
								id="tpl-name"
								onChange={(e) =>
									update({
										name: e.target.value
											.toLowerCase()
											.replace(/[^a-z0-9_]/g, "_"),
									})
								}
								placeholder="order_shipped"
								value={template.name}
							/>
							{issuesByField.name?.map((i) => (
								<p key={i.message} className="text-xs text-destructive">
									{i.message}
								</p>
							))}
						</div>
						<div className="space-y-1">
							<div className="flex items-center gap-1">
								<Label className="text-xs">Language</Label>
								<FieldHint text={HINT_LOCALE} />
							</div>
							<Select
								onValueChange={(v) => update({ language: v })}
								value={template.language}
							>
								<SelectTrigger className="h-8 w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="en_US">English (US)</SelectItem>
									<SelectItem value="en_GB">English (UK)</SelectItem>
									<SelectItem value="es_ES">Spanish</SelectItem>
									<SelectItem value="pt_BR">Portuguese (BR)</SelectItem>
									<SelectItem value="fr">French</SelectItem>
									<SelectItem value="de">German</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<div className="space-y-1">
							<div className="flex items-center gap-1">
								<Label className="text-xs">Category</Label>
								<FieldHint text={CATEGORY_HINTS[template.category]} />
							</div>
							<Select
								onValueChange={(v) =>
									update({ category: v as RichTemplate["category"] })
								}
								value={template.category}
							>
								<SelectTrigger className="h-8 w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem
										value="MARKETING"
										title={CATEGORY_HINTS.MARKETING}
									>
										Marketing
									</SelectItem>
									<SelectItem value="UTILITY" title={CATEGORY_HINTS.UTILITY}>
										Utility
									</SelectItem>
									<SelectItem
										title={CATEGORY_HINTS.AUTHENTICATION}
										value="AUTHENTICATION"
									>
										Authentication
									</SelectItem>
								</SelectContent>
							</Select>
						</div>
					</div>

					{/* === Header === */}
					<div className="rounded-lg border p-4 space-y-3">
						<div className="flex items-center justify-between">
							<Label className="text-sm font-medium">Header</Label>
							{template.header ? (
								<Button
									onClick={() => update({ header: undefined })}
									size="sm"
									variant="ghost"
								>
									<Trash2Icon className="size-3.5" /> Remove
								</Button>
							) : (
								<Button
									onClick={() =>
										update({ header: { format: "TEXT", text: "" } })
									}
									size="sm"
									variant="outline"
								>
									<PlusIcon className="size-3.5" /> Add header
								</Button>
							)}
						</div>
						{template.header && (
							<>
								<div className="flex items-center gap-2">
									<Label className="text-xs text-muted-foreground">
										Format
									</Label>
									<Select
										onValueChange={handleHeaderFormatChange}
										value={template.header.format}
									>
										<SelectTrigger className="h-8 w-40">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="TEXT">Text</SelectItem>
											<SelectItem value="IMAGE">Image</SelectItem>
											<SelectItem value="VIDEO">Video</SelectItem>
											<SelectItem value="DOCUMENT">Document</SelectItem>
										</SelectContent>
									</Select>
									{FORMAT_ICONS[template.header.format]}
								</div>
								{template.header.format === "TEXT" && (
									<>
										<div className="flex items-center justify-between">
											<Label className="text-xs" htmlFor="header-text">
												Header text
											</Label>
											<span className="text-xs text-muted-foreground">
												{template.header.text?.length ?? 0}/{HEADER_TEXT_MAX}
											</span>
										</div>
										<Textarea
											id="header-text"
											maxLength={HEADER_TEXT_MAX}
											onChange={(e) =>
												update({
													header: {
														// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
														...template.header!,
														text: e.target.value,
													},
												})
											}
											placeholder="Hello {{1}}!"
											rows={2}
											value={template.header.text ?? ""}
										/>
										{headerVarCount > 0 && (
											<div className="space-y-1">
												<Label className="text-xs" htmlFor="header-example">
													Sample value for review
												</Label>
												<Input
													id="header-example"
													onChange={(e) =>
														update({
															header: {
																// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
																...template.header!,
																example: e.target.value,
															},
														})
													}
													placeholder="Alice"
													value={template.header.example ?? ""}
												/>
											</div>
										)}
									</>
								)}
								{template.header.format !== "TEXT" && (
									<div className="rounded-md border border-dashed p-6 text-center">
										<div className="flex items-center justify-center gap-2 mb-2">
											{FORMAT_ICONS[template.header.format]}
											<span className="text-sm font-medium">
												{template.header.format === "IMAGE"
													? "Image"
													: template.header.format === "VIDEO"
														? "Video"
														: "Document"}
											</span>
										</div>
										<p className="text-xs text-muted-foreground">
											Media will be uploaded in the next step after submitting.
										</p>
									</div>
								)}
								{issuesByField.header?.map((i) => (
									<p key={i.message} className="text-xs text-destructive">
										{i.message}
									</p>
								))}
							</>
						)}
					</div>

					{/* === Body === */}
					<div className="rounded-lg border p-4 space-y-3">
						<div className="flex items-center justify-between">
							<div className="flex items-center gap-1">
								<Label className="text-sm font-medium" htmlFor="body-text">
									Body
								</Label>
								<FieldHint text={HINT_BODY} />
							</div>
							<span className="text-xs text-muted-foreground">
								{template.body.text.length}/{BODY_TEXT_MAX} · {bodyVarCount}{" "}
								variable{bodyVarCount !== 1 ? "s" : ""}
							</span>
						</div>
						<Textarea
							id="body-text"
							maxLength={BODY_TEXT_MAX}
							onChange={(e) =>
								update({ body: { ...template.body, text: e.target.value } })
							}
							placeholder="Hello {{1}}, your order {{2}} has been shipped."
							ref={bodyRef}
							rows={8}
							value={template.body.text}
						/>
						<div className="flex items-center gap-2">
							<Button
								onClick={insertVariable}
								size="sm"
								type="button"
								variant="outline"
							>
								<PlusIcon className="size-3.5" />
								Insert variable
							</Button>
							<span className="text-xs text-muted-foreground">
								Adds {`{{${bodyVarCount + 1}}}`} at cursor
							</span>
						</div>
						{bodyVariableNumbers.length > 0 && (
							<div className="space-y-1">
								<div className="flex items-center gap-1">
									<Label className="text-xs">Example values</Label>
									<FieldHint text={HINT_EXAMPLES} />
								</div>
								<div className="flex flex-wrap gap-2">
									{bodyVariableNumbers.map((n) => (
										<div
											className="flex items-center gap-1 rounded-md border px-2 py-1 text-sm"
											key={n}
										>
											<Label
												className="text-xs text-muted-foreground font-mono"
												htmlFor={`body-example-${n}`}
											>
												{`{{${n}}}`}
											</Label>
											<Input
												className="h-7 w-32 text-xs"
												id={`body-example-${n}`}
												onChange={(e) => updateBodyExample(n, e.target.value)}
												placeholder={`example ${n}`}
												value={template.body.examples?.[String(n)] ?? ""}
											/>
										</div>
									))}
								</div>
							</div>
						)}
						{issuesByField.body?.map((i) => (
							<p key={i.message} className="text-xs text-destructive">
								{i.message}
							</p>
						))}
					</div>

					{/* === Footer === */}
					<div className="rounded-lg border p-4 space-y-3">
						<div className="flex items-center justify-between">
							<Label className="text-sm font-medium">Footer</Label>
							{template.footer ? (
								<Button
									onClick={() => update({ footer: undefined })}
									size="sm"
									variant="ghost"
								>
									<Trash2Icon className="size-3.5" /> Remove
								</Button>
							) : (
								<Button
									onClick={() => update({ footer: { text: "" } })}
									size="sm"
									variant="outline"
								>
									<PlusIcon className="size-3.5" /> Add footer
								</Button>
							)}
						</div>
						{template.footer && (
							<>
								<div className="flex items-center justify-between">
									<Label className="text-xs" htmlFor="footer-text">
										Footer text
									</Label>
									<span className="text-xs text-muted-foreground">
										{template.footer.text.length}/{FOOTER_TEXT_MAX}
									</span>
								</div>
								<Input
									id="footer-text"
									maxLength={FOOTER_TEXT_MAX}
									onChange={(e) => update({ footer: { text: e.target.value } })}
									placeholder="Reply STOP to unsubscribe"
									value={template.footer.text}
								/>
								{issuesByField.footer?.map((i) => (
									<p key={i.message} className="text-xs text-destructive">
										{i.message}
									</p>
								))}
							</>
						)}
					</div>

					{/* === Buttons === */}
					<div className="rounded-lg border p-4 space-y-3">
						<div className="flex items-center justify-between">
							<div className="flex items-center gap-1">
								<Label className="text-sm font-medium">
									Buttons ({buttonCount}/{MAX_BUTTONS})
								</Label>
								<FieldHint text={HINT_BUTTONS} />
							</div>
							{buttonCount < MAX_BUTTONS ? (
								<Button
									onClick={() => addButton("QUICK_REPLY")}
									size="sm"
									variant="outline"
								>
									<PlusIcon className="size-3.5" /> Add button
								</Button>
							) : (
								<span className="text-xs text-muted-foreground">
									Max reached
								</span>
							)}
						</div>
						{template.buttons && template.buttons.length > 0 && (
							<ul className="space-y-2">
								{template.buttons.map((btn, idx) => (
									<li
										className="rounded-md border bg-muted/10 p-3 space-y-2"
										// biome-ignore lint/suspicious/noArrayIndexKey: index key is acceptable here
										key={idx}
									>
										<div className="flex items-center justify-between">
											<div className="flex items-center gap-2">
												<Select
													onValueChange={(v) =>
														updateButton(idx, {
															type: v as TemplateButtonType,
															...(v === "URL" ? { url: btn.url ?? "" } : {}),
															...(v === "PHONE_NUMBER"
																? { phone: btn.phone ?? "" }
																: {}),
														})
													}
													value={btn.type}
												>
													<SelectTrigger className="h-7 w-32 text-xs">
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														<SelectItem value="QUICK_REPLY">
															Quick reply
														</SelectItem>
														<SelectItem value="URL">URL</SelectItem>
														<SelectItem value="PHONE_NUMBER">Phone</SelectItem>
													</SelectContent>
												</Select>
											</div>
											<Button
												onClick={() => removeButton(idx)}
												size="icon"
												variant="ghost"
											>
												<Trash2Icon className="size-3.5" />
											</Button>
										</div>
										<Input
											maxLength={BUTTON_TEXT_MAX}
											onChange={(e: ChangeEvent<HTMLInputElement>) =>
												updateButton(idx, { text: e.target.value })
											}
											placeholder="Button text"
											value={btn.text}
										/>
										{btn.type === "URL" && (
											<Input
												onChange={(e: ChangeEvent<HTMLInputElement>) =>
													updateButton(idx, { url: e.target.value })
												}
												placeholder="https://example.com/{{1}}"
												value={btn.url ?? ""}
											/>
										)}
										{btn.type === "PHONE_NUMBER" && (
											<Input
												onChange={(e: ChangeEvent<HTMLInputElement>) =>
													updateButton(idx, { phone: e.target.value })
												}
												placeholder="+14155551234"
												value={btn.phone ?? ""}
											/>
										)}
									</li>
								))}
							</ul>
						)}
						{buttonCount === 0 && (
							<p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
								No buttons yet. Add a quick reply, URL, or phone button.
							</p>
						)}
						{issuesByField.buttons?.map((i) => (
							<p key={i.message} className="text-xs text-destructive">
								{i.message}
							</p>
						))}
					</div>
				</div>
			</div>

			{/* Right pane: Preview + Variable panel */}
			<div className="flex flex-col w-1/2">
				<div className="px-4 py-2 border-b bg-muted/30">
					<span className="text-sm font-medium">Preview</span>
				</div>
				<div className="flex-1 overflow-auto p-4 bg-muted/10">
					<WhatsAppTemplatePreview
						components={previewComponents}
						variableValues={variableValues}
					/>
				</div>
				{allVariables.length > 0 && (
					<div className="space-y-2 border-t p-3">
						<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Variable values
						</p>
						{allVariables.map((token) => (
							<div className="flex items-center gap-2" key={token}>
								<span className="w-14 truncate font-mono text-xs text-amber-600">
									{`{{${token}}}`}
								</span>
								<Input
									className="h-8 text-xs"
									onChange={(e) =>
										setVariableValues((v) => ({
											...v,
											[token]: e.target.value,
										}))
									}
									placeholder={`Value for ${token}`}
									value={variableValues[token] ?? ""}
								/>
							</div>
						))}
					</div>
				)}
			</div>
		</div>
	);
}
