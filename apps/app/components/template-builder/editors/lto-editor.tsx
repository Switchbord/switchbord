"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Switch } from "@repo/design-system/components/ui/switch";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type {
	BodyComponent,
	ButtonCopyCode,
	ButtonsComponent,
	LimitedTimeOfferComponent,
} from "@repo/domain";
import { ClockIcon } from "lucide-react";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const LTO_BODY_MAX = 1024;

// ---------------------------------------------------------------------------
// LTO Editor — main export
// ---------------------------------------------------------------------------

export interface LtoEditorValue {
	lto: LimitedTimeOfferComponent;
	body: BodyComponent;
	buttons: ButtonsComponent;
}

interface Props {
	value: LtoEditorValue;
	onChange: (next: LtoEditorValue) => void;
}

export function LtoEditor({ value, onChange }: Props) {
	const { lto, body, buttons } = value;
	const ltoData = lto.limited_time_offer;

	// Get the copy-code button (there should be exactly one)
	const copyCodeBtn = buttons.buttons.find(
		(b): b is ButtonCopyCode => b.type === "COPY_CODE",
	);
	const copyCodeExample = copyCodeBtn?.example[0] ?? "";

	const updateLto = (
		patch: Partial<LimitedTimeOfferComponent["limited_time_offer"]>,
	) => {
		onChange({
			...value,
			lto: {
				...lto,
				limited_time_offer: { ...ltoData, ...patch },
			},
		});
	};

	const updateBody = (patch: Partial<BodyComponent>) => {
		onChange({ ...value, body: { ...body, ...patch } });
	};

	const updateCopyCodeBtn = (exampleCode: string) => {
		const newBtn: ButtonCopyCode = {
			type: "COPY_CODE",
			example: [exampleCode],
		};
		const otherButtons = buttons.buttons.filter((b) => b.type !== "COPY_CODE");
		onChange({
			...value,
			buttons: { type: "BUTTONS", buttons: [...otherButtons, newBtn] },
		});
	};

	// Convert ms timestamp to datetime-local string
	const msToDatetimeLocal = (ms?: number): string => {
		if (!ms) return "";
		const d = new Date(ms);
		// datetime-local format: YYYY-MM-DDTHH:mm
		const pad = (n: number) => String(n).padStart(2, "0");
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
	};

	const datetimeLocalToMs = (value: string): number | undefined => {
		if (!value) return undefined;
		return new Date(value).getTime();
	};

	return (
		<div className="space-y-5">
			{/* LTO offer text */}
			<div className="space-y-1.5">
				<div className="flex items-center gap-2">
					<ClockIcon className="size-4 text-amber-500" />
					<Label className="text-sm font-medium">Limited-Time Offer</Label>
				</div>
				<p className="text-xs text-muted-foreground">
					This badge appears above the message body with an optional countdown.
				</p>
				<div className="space-y-1">
					<Label className="text-xs" htmlFor="lto-offer-text">
						Offer badge text
					</Label>
					<Input
						id="lto-offer-text"
						maxLength={60}
						onChange={(e) => updateLto({ text: e.target.value })}
						placeholder="e.g. Get 20% off — limited time!"
						value={ltoData.text}
					/>
					<p className="text-xs text-muted-foreground text-right">
						{ltoData.text.length}/60
					</p>
				</div>
			</div>

			{/* Expiration toggle */}
			<div className="space-y-2">
				<div className="flex items-center justify-between rounded-md border px-3 py-2">
					<div>
						<Label className="text-sm" htmlFor="lto-has-expiration">
							Has expiration
						</Label>
						<p className="text-xs text-muted-foreground">
							Show a countdown timer in the message
						</p>
					</div>
					<Switch
						checked={ltoData.has_expiration}
						id="lto-has-expiration"
						onCheckedChange={(checked) => {
							updateLto({
								has_expiration: checked,
								expiration_time_ms: checked
									? ltoData.expiration_time_ms
									: undefined,
							});
						}}
					/>
				</div>

				{ltoData.has_expiration && (
					<div className="space-y-1 pl-1">
						<Label className="text-xs" htmlFor="lto-expiration-time">
							Expiration date &amp; time
						</Label>
						<Input
							id="lto-expiration-time"
							min={new Date().toISOString().slice(0, 16)}
							onChange={(e) =>
								updateLto({
									expiration_time_ms: datetimeLocalToMs(e.target.value),
								})
							}
							type="datetime-local"
							value={msToDatetimeLocal(ltoData.expiration_time_ms)}
						/>
					</div>
				)}
			</div>

			{/* Body text */}
			<div className="space-y-1">
				<div className="flex items-center justify-between">
					<Label className="text-xs" htmlFor="lto-body">
						Message body
					</Label>
					<span className="text-xs text-muted-foreground">
						{(body.text ?? "").length}/{LTO_BODY_MAX}
					</span>
				</div>
				<Textarea
					id="lto-body"
					maxLength={LTO_BODY_MAX}
					onChange={(e) => updateBody({ text: e.target.value })}
					placeholder={
						"Use {{1}} for promo code, e.g. Your code is {{1}}. Show this at checkout!"
					}
					rows={4}
					value={body.text ?? ""}
				/>
				<p className="text-xs text-muted-foreground">
					Use{" "}
					<code className="rounded bg-muted px-1 text-[11px]">{"{{1}}"}</code>{" "}
					to insert the promo code variable.
				</p>
			</div>

			{/* Body example (for Meta approval) */}
			<div className="space-y-1">
				<Label className="text-xs" htmlFor="lto-body-example">
					Body variable example (for Meta review)
				</Label>
				<Input
					id="lto-body-example"
					onChange={(e) => {
						const ex = e.target.value;
						updateBody({
							example: ex ? { body_text: [[ex]] } : undefined,
						});
					}}
					placeholder="e.g. PROMO20"
					value={
						Array.isArray(body.example?.body_text?.[0])
							? (body.example?.body_text?.[0][0] ?? "")
							: ""
					}
				/>
				<p className="text-xs text-muted-foreground">
					Sample value shown to Meta reviewers for{" "}
					<code className="rounded bg-muted px-1 text-[11px]">{"{{1}}"}</code>.
				</p>
			</div>

			{/* Copy code button */}
			<div className="space-y-2 rounded-md border p-3 bg-muted/10">
				<Label className="text-sm font-medium">Copy Code button</Label>
				<p className="text-xs text-muted-foreground">
					The LTO template requires exactly one COPY_CODE button. The coupon
					code is provided at send time.
				</p>
				<div className="space-y-1">
					<Label className="text-xs" htmlFor="lto-coupon-example">
						Example coupon code (for Meta review)
					</Label>
					<Input
						id="lto-coupon-example"
						onChange={(e) => updateCopyCodeBtn(e.target.value)}
						placeholder="e.g. SUMMER20"
						value={copyCodeExample}
					/>
				</div>
				<div className="flex h-10 items-center justify-center rounded-md border border-dashed bg-background gap-2">
					<span className="text-[13px] font-medium text-[#00A5F4]">
						📋 Copy offer code
					</span>
				</div>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Factory — creates a default LtoEditorValue
// ---------------------------------------------------------------------------

export function createEmptyLtoValue(): LtoEditorValue {
	return {
		lto: {
			type: "LIMITED_TIME_OFFER",
			limited_time_offer: {
				text: "",
				has_expiration: false,
			},
		},
		body: {
			type: "BODY",
			text: "",
		},
		buttons: {
			type: "BUTTONS",
			buttons: [{ type: "COPY_CODE", example: [""] }],
		},
	};
}
