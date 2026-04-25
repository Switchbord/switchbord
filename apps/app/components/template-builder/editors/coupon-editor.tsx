"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type {
	BodyComponent,
	ButtonsComponent,
	FooterComponent,
	WaComponent,
} from "@repo/domain";

// ---------------------------------------------------------------------------
// Coupon template shape helpers
// ---------------------------------------------------------------------------

export interface CouponTemplateState {
	body: BodyComponent;
	footer: FooterComponent | null;
	buttons: ButtonsComponent;
}

export function buildCouponComponents(
	state: CouponTemplateState,
): WaComponent[] {
	const comps: WaComponent[] = [state.body];
	if (state.footer) comps.push(state.footer);
	comps.push(state.buttons);
	return comps;
}

export function couponStateFromComponents(
	components: WaComponent[],
): CouponTemplateState {
	const body = (components.find((c) => c.type === "BODY") as BodyComponent) ?? {
		type: "BODY",
		text: "Use code {{1}} at checkout for your exclusive discount.",
		example: { body_text: [["PROMO20"]] },
	};
	const footer =
		(components.find((c) => c.type === "FOOTER") as FooterComponent) ?? null;
	const buttons = (components.find(
		(c) => c.type === "BUTTONS",
	) as ButtonsComponent) ?? {
		type: "BUTTONS",
		buttons: [{ type: "COPY_CODE", example: ["PROMO20"] }],
	};
	return { body, footer, buttons };
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
	components: WaComponent[];
	onChange: (next: WaComponent[]) => void;
}

const BODY_MAX = 1024;
const FOOTER_MAX = 60;

// ---------------------------------------------------------------------------
// CouponEditor
// ---------------------------------------------------------------------------

export function CouponEditor({ components, onChange }: Props) {
	const state = couponStateFromComponents(components);

	const update = (partial: Partial<CouponTemplateState>) => {
		const next: CouponTemplateState = { ...state, ...partial };
		onChange(buildCouponComponents(next));
	};

	// Extract the current promo code from the COPY_CODE button example.
	const copyCodeBtn = state.buttons.buttons.find((b) => b.type === "COPY_CODE");
	const promoCode =
		copyCodeBtn && "example" in copyCodeBtn ? copyCodeBtn.example[0] : "";

	// Sync promo code to body example + COPY_CODE example.
	const handlePromoCodeChange = (code: string) => {
		const updatedBody: BodyComponent = {
			...state.body,
			example: { body_text: [[code]] },
		};
		const updatedButtons: ButtonsComponent = {
			type: "BUTTONS",
			buttons: [{ type: "COPY_CODE", example: [code] }],
		};
		update({ body: updatedBody, buttons: updatedButtons });
	};

	return (
		<div className="space-y-5">
			{/* Body */}
			<div className="space-y-2">
				<div className="flex items-center justify-between">
					<Label htmlFor="coupon-body">Body</Label>
					<span className="text-xs text-muted-foreground">
						{state.body.text?.length ?? 0}/{BODY_MAX}
					</span>
				</div>
				<Textarea
					id="coupon-body"
					maxLength={BODY_MAX}
					onChange={(e) =>
						update({
							body: { ...state.body, text: e.target.value },
						})
					}
					placeholder="Use code {{1}} at checkout for your exclusive discount."
					rows={5}
					value={state.body.text ?? ""}
				/>
				<p className="text-xs text-muted-foreground">
					Use <code className="font-mono">{"{{1}}"}</code> where the promo code
					should appear in the body text.
				</p>
			</div>

			{/* Promo code example (synced to body example + COPY_CODE button) */}
			<div className="space-y-2">
				<Label htmlFor="coupon-code">Promo code</Label>
				<Input
					id="coupon-code"
					onChange={(e) => handlePromoCodeChange(e.target.value)}
					placeholder="e.g. SUMMER25"
					value={promoCode}
				/>
				<p className="text-xs text-muted-foreground">
					This value is used as the example for {"{{1}}"} and pre-fills the
					copy-code button.
				</p>
			</div>

			{/* Copy-code button (read-only — always present) */}
			<div className="space-y-2 rounded-md border bg-muted/20 p-3">
				<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Copy Code Button
				</p>
				<p className="text-sm text-muted-foreground">
					A single Copy Code button is automatically added to this template. It
					lets users copy the promo code directly from WhatsApp.
				</p>
				<div className="flex h-9 items-center justify-center gap-2 rounded-md border bg-white px-3 text-[14px] font-medium text-[#00A5F4]">
					<svg
						aria-hidden="true"
						className="size-4"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						viewBox="0 0 24 24"
					>
						<title>Copy</title>
						<rect height="13" rx="2" ry="2" width="13" x="9" y="9" />
						<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
					</svg>
					Copy code
				</div>
			</div>

			{/* Optional footer */}
			<div className="space-y-2">
				<div className="flex items-center justify-between">
					<Label htmlFor="coupon-footer">Footer (optional)</Label>
					{state.footer && (
						<Button
							onClick={() => update({ footer: null })}
							size="sm"
							type="button"
							variant="ghost"
							className="h-7 px-2 text-destructive hover:text-destructive"
						>
							Remove
						</Button>
					)}
				</div>
				{state.footer ? (
					<>
						<Input
							id="coupon-footer"
							maxLength={FOOTER_MAX}
							onChange={(e) =>
								update({
									footer: { type: "FOOTER", text: e.target.value },
								})
							}
							placeholder="T&Cs apply. Offer expires soon."
							value={state.footer.text ?? ""}
						/>
						<span className="text-xs text-muted-foreground">
							{state.footer.text?.length ?? 0}/{FOOTER_MAX}
						</span>
					</>
				) : (
					<Button
						onClick={() =>
							update({ footer: { type: "FOOTER", text: "" } })
						}
						size="sm"
						type="button"
						variant="outline"
					>
						Add footer
					</Button>
				)}
			</div>
		</div>
	);
}
