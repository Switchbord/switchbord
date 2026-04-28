"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@repo/design-system/components/ui/resizable";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Separator } from "@repo/design-system/components/ui/separator";
import { Switch } from "@repo/design-system/components/ui/switch";
import type {
	CarouselComponent,
	DegreesOfFreedomSpec,
	LimitedTimeOfferComponent,
	ParameterFormat,
	WaComponent,
	WaTemplateCategory,
} from "@repo/domain";
import { ensureAuthOtpButton } from "@repo/domain";
import { ChevronDownIcon } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import type { Layout } from "react-resizable-panels";
import { toast } from "sonner";
import { useTemplateStudioStore } from "../../stores/template-studio-store";
import { WhatsAppTemplatePreview } from "../whatsapp-template-preview";
import { ComponentTree } from "./component-tree";
import { BodyEditor } from "./editors/body-editor";
import { ButtonsEditor } from "./editors/buttons-editor";
import {
	buildCallPermissionComponents,
	CallPermissionEditor,
	callPermissionStateFromComponents,
} from "./editors/call-permission-editor";
import { CAROUSEL_CARDS_MIN, CarouselEditor } from "./editors/carousel-editor";
import { CouponEditor } from "./editors/coupon-editor";
import { FooterEditor } from "./editors/footer-editor";
import { HeaderMediaEditor } from "./editors/header-media-editor";
import { HeaderTextEditor } from "./editors/header-text-editor";
import { createEmptyLtoValue, LtoEditor } from "./editors/lto-editor";
import { VariablePanel } from "./editors/variable-panel";
import { type BuilderTemplate, createEmptyTemplate } from "./template-mapper";

export type ComponentKey =
	| "HEADER"
	| "BODY"
	| "FOOTER"
	| "BUTTONS"
	| "CAROUSEL";

type TemplateMode =
	| "standard"
	| "carousel"
	| "coupon_code"
	| "lto"
	| "call_permission";

const LANGUAGES: Array<{ value: string; label: string }> = [
	{ value: "en_US", label: "English (US)" },
	{ value: "en_GB", label: "English (UK)" },
	{ value: "es_ES", label: "Spanish (ES)" },
	{ value: "pt_BR", label: "Portuguese (BR)" },
	{ value: "fr", label: "French" },
	{ value: "de", label: "German" },
	{ value: "it", label: "Italian" },
	{ value: "nl", label: "Dutch" },
	{ value: "pl", label: "Polish" },
	{ value: "ar", label: "Arabic" },
	{ value: "hi", label: "Hindi" },
];

interface Props {
	mode: "create" | "edit";
	workspaceId: string;
	initialTemplate?: BuilderTemplate;
}

export function TemplateBuilderShell({ mode, initialTemplate }: Props) {
	const router = useRouter();
	const [template, setTemplate] = useState<BuilderTemplate>(
		initialTemplate ?? createEmptyTemplate(),
	);
	const [selected, setSelected] = useState<ComponentKey>("BODY");
	const [variableValues, setVariableValues] = useState<Record<string, string>>(
		{},
	);
	const [saving, setSaving] = useState(false);
	const [submitting, setSubmitting] = useState(false);

	const { builderLayout, setBuilderLayout } = useTemplateStudioStore();

	// Detect if this is a carousel template.
	const templateMode: TemplateMode = useMemo(
		() =>
			template.components.some((c) => c.type === "CAROUSEL")
				? "carousel"
				: template.components.some((c) => c.type === "LIMITED_TIME_OFFER")
					? "lto"
					: template.components.some(
								(c) =>
									c.type === "BUTTONS" &&
									"buttons" in c &&
									Array.isArray(c.buttons) &&
									c.buttons.some(
										(b: { type: string }) => b.type === "COPY_CODE",
									),
							)
						? "coupon_code"
						: template.components.some(
									(c) => c.type === "CALL_PERMISSION_REQUEST",
								)
							? "call_permission"
							: "standard",
		[template.components],
	);

	const switchMode = useCallback(
		(mode: TemplateMode) => {
			if (mode === "carousel") {
				// Switch to carousel: replace components with BODY + CAROUSEL.
				const existingBody = template.components.find((c) => c.type === "BODY");
				const bodyComp: WaComponent = existingBody ?? {
					type: "BODY",
					text: "",
				};
				const carouselComp: CarouselComponent = {
					type: "CAROUSEL",
					cards: Array.from({ length: CAROUSEL_CARDS_MIN }, () => ({
						components: [
							{ type: "HEADER" as const, format: "IMAGE" as const },
							{ type: "BODY" as const, text: "" },
							{ type: "BUTTONS" as const, buttons: [] },
						],
					})),
				};
				setTemplate((prev) => ({
					...prev,
					category: "MARKETING", // carousel must be MARKETING
					components: [bodyComp, carouselComp],
					updatedAt: new Date().toISOString(),
				}));
				setSelected("CAROUSEL");
			} else if (mode === "coupon_code") {
				// Switch to coupon_code: set MARKETING category + inject BODY + BUTTONS(COPY_CODE).
				const existingBody = template.components.find((c) => c.type === "BODY");
				const bodyComp: WaComponent = existingBody ?? {
					type: "BODY",
					text: "Use code {{1}} at checkout for your exclusive discount.",
					example: { body_text: [["PROMO20"]] },
				};
				const couponButtons: WaComponent = {
					type: "BUTTONS",
					buttons: [{ type: "COPY_CODE", example: ["PROMO20"] }],
				};
				setTemplate((prev) => ({
					...prev,
					category: "MARKETING", // coupon_code must be MARKETING
					components: [bodyComp, couponButtons],
					updatedAt: new Date().toISOString(),
				}));
				setSelected("BODY");
			} else if (mode === "lto") {
				// Switch to LTO: set MARKETING category + inject LTO_COMPONENT + BODY + BUTTONS(COPY_CODE).
				const empty = createEmptyLtoValue();
				const ltoComps: WaComponent[] = [
					empty.lto as LimitedTimeOfferComponent,
					empty.body,
					empty.buttons,
				];
				setTemplate((prev) => ({
					...prev,
					category: "MARKETING", // LTO must be MARKETING
					components: ltoComps,
					updatedAt: new Date().toISOString(),
				}));
				setSelected("BODY");
			} else if (mode === "call_permission") {
				// Switch to call_permission: set MARKETING category + inject BODY + CALL_PERMISSION_REQUEST.
				const cprComps = buildCallPermissionComponents(
					callPermissionStateFromComponents(template.components),
				);
				setTemplate((prev) => ({
					...prev,
					category: "MARKETING", // call_permission must be MARKETING
					components: cprComps,
					updatedAt: new Date().toISOString(),
				}));
				setSelected("BODY");
			} else {
				// Switch to standard: remove carousel/LTO components.
				const existingBody = template.components.find((c) => c.type === "BODY");
				const bodyComp: WaComponent = existingBody ?? {
					type: "BODY",
					text: "",
				};
				setTemplate((prev) => ({
					...prev,
					components: [bodyComp],
					updatedAt: new Date().toISOString(),
				}));
				setSelected("BODY");
			}
		},
		[template.components],
	);

	const update = useCallback((patch: Partial<BuilderTemplate>) => {
		setTemplate((prev) => ({
			...prev,
			...patch,
			updatedAt: new Date().toISOString(),
		}));
	}, []);

	const updateComponent = useCallback(
		(type: ComponentKey, next: WaComponent | null) => {
			setTemplate((prev) => {
				const others = prev.components.filter((c) => c.type !== type);
				const nextComponents = next ? [...others, next] : others;
				// Keep consistent top→bottom ordering for rendering.
				const order: ComponentKey[] = [
					"HEADER",
					"BODY",
					"FOOTER",
					"BUTTONS",
					"CAROUSEL",
				];
				nextComponents.sort(
					(a, b) =>
						order.indexOf(a.type as ComponentKey) -
						order.indexOf(b.type as ComponentKey),
				);
				return {
					...prev,
					components: nextComponents,
					updatedAt: new Date().toISOString(),
				};
			});
		},
		[],
	);

	const addComponent = useCallback(
		(type: ComponentKey) => {
			if (template.components.some((c) => c.type === type)) {
				setSelected(type);
				return;
			}
			let nextComponent: WaComponent;
			switch (type) {
				case "HEADER":
					nextComponent = { type: "HEADER", format: "TEXT", text: "" };
					break;
				case "BODY":
					nextComponent = { type: "BODY", text: "" };
					break;
				case "FOOTER":
					nextComponent = { type: "FOOTER", text: "" };
					break;
				case "BUTTONS":
					nextComponent = { type: "BUTTONS", buttons: [] };
					break;
				case "CAROUSEL":
					nextComponent = {
						type: "CAROUSEL",
						cards: Array.from({ length: CAROUSEL_CARDS_MIN }, () => ({
							components: [
								{ type: "HEADER" as const, format: "IMAGE" as const },
								{ type: "BODY" as const, text: "" },
								{ type: "BUTTONS" as const, buttons: [] },
							],
						})),
					};
					break;
				default:
					return;
			}
			updateComponent(type, nextComponent);
			setSelected(type);
		},
		[template.components, updateComponent],
	);

	const removeComponent = useCallback(
		(type: ComponentKey) => {
			if (type === "BODY") return;
			updateComponent(type, null);
			if (selected === type) setSelected("BODY");
		},
		[selected, updateComponent],
	);

	const components = template.components;
	const header = components.find((c) => c.type === "HEADER");
	const body = components.find((c) => c.type === "BODY");
	const footer = components.find((c) => c.type === "FOOTER");
	const buttons = components.find((c) => c.type === "BUTTONS");

	// Detect variables for the right-pane sample panel.
	const variableTokens = useMemo(() => {
		const set = new Set<string>();
		const walk = (comps: WaComponent[]) => {
			for (const c of comps) {
				if ("text" in c && typeof c.text === "string") {
					for (const m of (c.text as string).matchAll(/\{\{(\d+)\}\}/g)) {
						set.add(m[1]);
					}
				}
				if (c.type === "CAROUSEL" && "cards" in c) {
					for (const card of c.cards) {
						walk(card.components as WaComponent[]);
					}
				}
			}
		};
		walk(components);
		return [...set].sort((a, b) => Number(a) - Number(b));
	}, [components]);

	const persist = useCallback(
		async (action: "draft" | "submit") => {
			// Auto-inject OTP for AUTHENTICATION on save.
			const normalizedComponents = ensureAuthOtpButton(
				template.category,
				template.components,
			);
			const payload = {
				name: template.name,
				language: template.language,
				category: template.category,
				parameterFormat: template.parameterFormat,
				components: normalizedComponents,
				degreesOfFreedomSpec: template.degreesOfFreedomSpec,
			};
			const isEdit = mode === "edit";
			const url =
				isEdit && template.id
					? `/api/templates/${template.id}`
					: "/api/templates";
			const method = isEdit && template.id ? "PUT" : "POST";
			const res = await fetch(url, {
				method,
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload),
			});
			const json = (await res.json().catch(() => ({}))) as {
				template?: BuilderTemplate;
				error?: string;
				message?: string;
			};
			if (!res.ok) {
				throw new Error(json.message ?? json.error ?? "save_failed");
			}
			if (json.template) {
				setTemplate(json.template);
			}
			if (action === "submit" && json.template?.id) {
				const sub = await fetch(`/api/templates/${json.template.id}/submit`, {
					method: "POST",
				});
				const subJson = (await sub.json().catch(() => ({}))) as {
					template?: BuilderTemplate;
					error?: string;
					message?: string;
				};
				if (!sub.ok) {
					throw new Error(subJson.message ?? subJson.error ?? "submit_failed");
				}
				if (subJson.template) setTemplate(subJson.template);
			}
			return json.template;
		},
		[mode, template],
	);

	const onSaveDraft = async () => {
		setSaving(true);
		try {
			const saved = await persist("draft");
			toast.success("Draft saved");
			if (mode === "create" && saved?.id) {
				router.replace(`/templates/${saved.id}/edit` as Route);
			}
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to save draft");
		} finally {
			setSaving(false);
		}
	};

	const onSubmit = async () => {
		setSubmitting(true);
		try {
			await persist("submit");
			toast.success("Submitted to WhatsApp for review");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Submit failed");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<div className="flex flex-col h-full">
			{/* Top toolbar */}
			<div className="flex items-center gap-3 border-b px-4 py-2 bg-background">
				<div className="flex items-center gap-2">
					<Label className="text-xs text-muted-foreground" htmlFor="tpl-name">
						Name
					</Label>
					<Input
						className="h-8 w-56 font-mono text-sm"
						id="tpl-name"
						onChange={(e) =>
							update({
								name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
							})
						}
						placeholder="order_shipped"
						value={template.name}
					/>
				</div>
				<Separator orientation="vertical" className="h-6" />
				<div className="flex items-center gap-2">
					<Label className="text-xs text-muted-foreground">Language</Label>
					<Select
						onValueChange={(v) => update({ language: v })}
						value={template.language}
					>
						<SelectTrigger className="h-8 w-36">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{LANGUAGES.map((l) => (
								<SelectItem key={l.value} value={l.value}>
									{l.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className="flex items-center gap-2">
					<Label className="text-xs text-muted-foreground">Type</Label>
					<Select
						onValueChange={(v) => switchMode(v as TemplateMode)}
						value={templateMode}
					>
						<SelectTrigger className="h-8 w-32">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="standard">Standard</SelectItem>
							<SelectItem value="carousel">Carousel</SelectItem>
							<SelectItem value="coupon_code">Coupon Code</SelectItem>
							<SelectItem value="lto">Limited-Time Offer</SelectItem>
							<SelectItem value="call_permission">Call Permission</SelectItem>
						</SelectContent>
					</Select>
				</div>
				<div className="flex items-center gap-2">
					<Label className="text-xs text-muted-foreground">Category</Label>
					<Select
						onValueChange={(v) => update({ category: v as WaTemplateCategory })}
						value={template.category}
						disabled={
							templateMode === "carousel" || templateMode === "call_permission"
						}
					>
						<SelectTrigger className="h-8 w-36">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="MARKETING">Marketing</SelectItem>
							<SelectItem value="UTILITY">Utility</SelectItem>
							<SelectItem value="AUTHENTICATION">Authentication</SelectItem>
						</SelectContent>
					</Select>
				</div>
				<div className="flex items-center gap-2">
					<Label className="text-xs text-muted-foreground">Params</Label>
					<Select
						onValueChange={(v) =>
							update({ parameterFormat: v as ParameterFormat })
						}
						value={template.parameterFormat}
					>
						<SelectTrigger className="h-8 w-32">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="POSITIONAL">Positional</SelectItem>
							<SelectItem value="NAMED">Named</SelectItem>
						</SelectContent>
					</Select>
				</div>

				<div className="ml-auto flex items-center gap-2">
					<Button
						disabled={saving}
						onClick={onSaveDraft}
						size="sm"
						variant="outline"
					>
						{saving ? "Saving…" : "Save as draft"}
					</Button>
					<Button
						className="bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-500 dark:hover:bg-emerald-400"
						disabled={submitting}
						onClick={onSubmit}
						size="sm"
					>
						{submitting ? "Submitting…" : "Submit for review"}
					</Button>
				</div>
			</div>

			<div className="flex-1 min-h-0">
				<ResizablePanelGroup
					orientation="horizontal"
					defaultLayout={builderLayout as unknown as Layout}
					onLayoutChanged={(layout) =>
						setBuilderLayout(layout as unknown as number[])
					}
				>
					{/* Left pane: structure tree + palette */}
					<ResizablePanel defaultSize={28} minSize={18} maxSize={38}>
						<div className="flex flex-col h-full border-r">
							<div className="px-3 py-2 border-b bg-muted/30">
								<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Structure
								</p>
							</div>
							<ComponentTree
								components={components}
								onAdd={addComponent}
								onRemove={removeComponent}
								onSelect={setSelected}
								selected={selected}
							/>
						</div>
					</ResizablePanel>
					<ResizableHandle withHandle />

					{/* Center pane: editor */}
					<ResizablePanel defaultSize={44} minSize={30} maxSize={60}>
						<div className="flex flex-col h-full overflow-y-auto">
							<div className="px-4 py-2 border-b bg-muted/30">
								<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Edit {selected}
								</p>
							</div>
							<div className="flex-1 p-4 space-y-4">
								{selected === "HEADER" &&
									(!header || header.type !== "HEADER") && (
										<EmptyEditor
											message="No header component."
											onAdd={() => addComponent("HEADER")}
										/>
									)}
								{selected === "HEADER" &&
									header?.type === "HEADER" &&
									header.format === "TEXT" && (
										<HeaderTextEditor
											onChange={(c) => updateComponent("HEADER", c)}
											value={header}
										/>
									)}
								{selected === "HEADER" &&
									header?.type === "HEADER" &&
									header.format !== "TEXT" &&
									header.format !== "LOCATION" && (
										<HeaderMediaEditor
											onChange={(c) => updateComponent("HEADER", c)}
											value={header}
										/>
									)}
								{selected === "HEADER" && header?.type === "HEADER" && (
									<HeaderFormatSwitcher
										current={header.format}
										onChange={(fmt) => {
											if (fmt === "TEXT") {
												updateComponent("HEADER", {
													type: "HEADER",
													format: "TEXT",
													text: "",
												});
											} else if (fmt === "LOCATION") {
												updateComponent("HEADER", {
													type: "HEADER",
													format: "LOCATION",
												});
											} else {
												updateComponent("HEADER", {
													type: "HEADER",
													format: fmt,
													example: { header_handle: [""] },
												});
											}
										}}
									/>
								)}

								{selected === "BODY" && body?.type === "BODY" && (
									<BodyEditor
										onChange={(c) => updateComponent("BODY", c)}
										parameterFormat={template.parameterFormat}
										value={body}
									/>
								)}
								{selected === "FOOTER" && footer?.type !== "FOOTER" && (
									<EmptyEditor
										message="No footer component."
										onAdd={() => addComponent("FOOTER")}
									/>
								)}
								{selected === "FOOTER" && footer?.type === "FOOTER" && (
									<FooterEditor
										onChange={(c) => updateComponent("FOOTER", c)}
										value={footer}
									/>
								)}
								{selected === "BUTTONS" && buttons?.type !== "BUTTONS" && (
									<EmptyEditor
										message="No buttons component."
										onAdd={() => addComponent("BUTTONS")}
									/>
								)}
								{selected === "BUTTONS" && buttons?.type === "BUTTONS" && (
									<ButtonsEditor
										category={template.category}
										onChange={(c) => updateComponent("BUTTONS", c)}
										value={buttons}
									/>
								)}
								{selected === "CAROUSEL" &&
									templateMode === "carousel" &&
									(() => {
										const carouselComp = components.find(
											(c): c is CarouselComponent => c.type === "CAROUSEL",
										);
										if (!carouselComp) return null;
										return (
											<CarouselEditor
												onChange={(next) => updateComponent("CAROUSEL", next)}
												value={carouselComp}
											/>
										);
									})()}
								{templateMode === "coupon_code" && (
									<CouponEditor
										components={components}
										onChange={(next) =>
											setTemplate((prev) => ({
												...prev,
												components: next,
												updatedAt: new Date().toISOString(),
											}))
										}
									/>
								)}
								{templateMode === "lto" &&
									(() => {
										const ltoComp = components.find(
											(c): c is LimitedTimeOfferComponent =>
												c.type === "LIMITED_TIME_OFFER",
										);
										const bodyComp = components.find((c) => c.type === "BODY");
										const buttonsComp = components.find(
											(c) => c.type === "BUTTONS",
										);
										if (!ltoComp) return null;
										return (
											<LtoEditor
												value={{
													lto: ltoComp,
													body:
														bodyComp?.type === "BODY"
															? bodyComp
															: { type: "BODY", text: "" },
													buttons:
														buttonsComp?.type === "BUTTONS"
															? buttonsComp
															: {
																	type: "BUTTONS",
																	buttons: [
																		{ type: "COPY_CODE", example: [""] },
																	],
																},
												}}
												onChange={(next) => {
													setTemplate((prev) => {
														const others = prev.components.filter(
															(c) =>
																c.type !== "LIMITED_TIME_OFFER" &&
																c.type !== "BODY" &&
																c.type !== "BUTTONS",
														);
														return {
															...prev,
															components: [
																...others,
																next.lto,
																next.body,
																next.buttons,
															],
															updatedAt: new Date().toISOString(),
														};
													});
												}}
											/>
										);
									})()}

								{templateMode === "call_permission" && (
									<CallPermissionEditor
										components={components}
										onChange={(next) =>
											setTemplate((prev) => ({
												...prev,
												components: next,
												updatedAt: new Date().toISOString(),
											}))
										}
									/>
								)}

								{/* BORD-366: Creative Optimizations — only for MARKETING templates */}
								{template.category === "MARKETING" && (
									<CreativeOptimizationsPanel
										value={template.degreesOfFreedomSpec}
										onChange={(spec) => update({ degreesOfFreedomSpec: spec })}
									/>
								)}
							</div>
						</div>
					</ResizablePanel>
					<ResizableHandle withHandle />

					{/* Right pane: preview */}
					<ResizablePanel defaultSize={28} minSize={20} maxSize={40}>
						<div className="flex flex-col h-full border-l">
							<div className="px-4 py-2 border-b bg-muted/30">
								<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Preview
								</p>
							</div>
							<div className="flex-1 overflow-auto p-4 bg-muted/10">
								<WhatsAppTemplatePreview
									components={
										components as Array<{
											type:
												| "HEADER"
												| "BODY"
												| "FOOTER"
												| "BUTTONS"
												| "CAROUSEL"
												| "LIMITED_TIME_OFFER";
											format?:
												| "TEXT"
												| "IMAGE"
												| "VIDEO"
												| "DOCUMENT"
												| "LOCATION";
											text?: string;
											buttons?: Array<{
												type: string;
												text: string;
												url?: string;
											}>;
											cards?: Array<{
												components: Array<{
													type: string;
													format?: string;
													text?: string;
													buttons?: Array<{ type: string; text?: string }>;
												}>;
											}>;
											limited_time_offer?: {
												text: string;
												has_expiration: boolean;
												expiration_time_ms?: number;
											};
										}>
									}
									variableValues={variableValues}
								/>
							</div>
							<VariablePanel
								onChange={setVariableValues}
								values={variableValues}
								variableTokens={variableTokens}
							/>
						</div>
					</ResizablePanel>
				</ResizablePanelGroup>
			</div>
		</div>
	);
}

function EmptyEditor({
	message,
	onAdd,
}: {
	message: string;
	onAdd: () => void;
}) {
	return (
		<div className="rounded-lg border border-dashed p-6 text-center space-y-3">
			<p className="text-sm text-muted-foreground">{message}</p>
			<Button onClick={onAdd} size="sm" variant="outline">
				Add component
			</Button>
		</div>
	);
}

// ── BORD-366: Creative Optimizations panel ──────────────────────────────────

function CreativeOptimizationsPanel({
	value,
	onChange,
}: {
	value?: DegreesOfFreedomSpec;
	onChange: (spec: DegreesOfFreedomSpec | undefined) => void;
}) {
	const [open, setOpen] = useState(false);

	const spec = value?.creative_features_spec ?? {};
	const imageHandle = spec.image_handle ?? false;
	const bodyText = spec.body_text ?? false;
	const samplingRate = spec.using_opt_in_out_signals?.sampling_rate ?? 1.0;

	const updateSpec = (patch: Partial<typeof spec>) => {
		const next = { ...spec, ...patch };
		// If everything is falsy/defaults, clear the spec
		const isEmpty =
			!next.image_handle &&
			!next.body_text &&
			next.using_opt_in_out_signals?.sampling_rate === undefined;
		onChange(isEmpty ? undefined : { creative_features_spec: next });
	};

	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<CollapsibleTrigger asChild>
				<button
					type="button"
					className="flex w-full items-center justify-between rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground hover:text-foreground transition-colors mt-4"
				>
					<span className="font-medium">Advanced: Creative Optimizations</span>
					<ChevronDownIcon
						className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
					/>
				</button>
			</CollapsibleTrigger>
			<CollapsibleContent>
				<div className="mt-2 rounded-lg border bg-muted/20 p-4 space-y-4">
					<p className="text-xs text-muted-foreground">
						Let Meta A/B test creative variations for this marketing template
						(MM API only). Meta may show different image or body text variants
						to optimize engagement.
					</p>

					{/* Image variations */}
					<div className="flex items-center justify-between gap-3">
						<div className="flex-1 min-w-0 space-y-0.5">
							<Label className="text-sm font-medium leading-none">
								Let Meta test image variations
							</Label>
							<p className="text-xs text-muted-foreground">
								Meta may substitute the header image with tested alternatives.
							</p>
						</div>
						<Switch
							checked={imageHandle}
							onCheckedChange={(checked) =>
								updateSpec({ image_handle: checked || undefined })
							}
						/>
					</div>

					<Separator />

					{/* Body text variations */}
					<div className="flex items-center justify-between gap-3">
						<div className="flex-1 min-w-0 space-y-0.5">
							<Label className="text-sm font-medium leading-none">
								Let Meta test body text variations
							</Label>
							<p className="text-xs text-muted-foreground">
								Meta may rephrase the body text while preserving meaning.
							</p>
						</div>
						<Switch
							checked={bodyText}
							onCheckedChange={(checked) =>
								updateSpec({ body_text: checked || undefined })
							}
						/>
					</div>

					<Separator />

					{/* Sampling rate */}
					<div className="space-y-2">
						<div className="flex items-center justify-between gap-3">
							<Label
								className="text-sm font-medium leading-none"
								htmlFor="sampling-rate"
							>
								Opt-in/out signal sampling rate
							</Label>
							<span className="text-sm font-mono text-muted-foreground">
								{samplingRate.toFixed(2)}
							</span>
						</div>
						<p className="text-xs text-muted-foreground">
							Fraction of users (0.0–1.0) whose opt-in/out signals Meta uses for
							optimisation. Default 1.0 = all users.
						</p>
						<input
							id="sampling-rate"
							type="range"
							min={0}
							max={1}
							step={0.05}
							value={samplingRate}
							onChange={(e) => {
								const rate = Number.parseFloat(e.target.value);
								updateSpec({
									using_opt_in_out_signals: { sampling_rate: rate },
								});
							}}
							className="w-full accent-primary"
						/>
					</div>
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
}

function HeaderFormatSwitcher({
	current,
	onChange,
}: {
	current: "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
	onChange: (fmt: "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION") => void;
}) {
	return (
		<div className="flex items-center gap-2 pt-2 border-t">
			<Label className="text-xs text-muted-foreground">Format</Label>
			<Select
				onValueChange={(v) => onChange(v as typeof current)}
				value={current}
			>
				<SelectTrigger className="h-8 w-40">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="TEXT">Text</SelectItem>
					<SelectItem value="IMAGE">Image</SelectItem>
					<SelectItem value="VIDEO">Video</SelectItem>
					<SelectItem value="DOCUMENT">Document</SelectItem>
					<SelectItem value="LOCATION">Location</SelectItem>
				</SelectContent>
			</Select>
		</div>
	);
}
