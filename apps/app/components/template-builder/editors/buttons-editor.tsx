"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import type {
	ButtonsComponent,
	WaButton,
	WaTemplateCategory,
} from "@repo/domain";
import { PlusIcon, Trash2Icon } from "lucide-react";

interface Props {
	value: ButtonsComponent;
	category: WaTemplateCategory;
	onChange: (next: ButtonsComponent) => void;
}

const CAPS: Record<WaButton["type"], number> = {
	QUICK_REPLY: 10,
	URL: 2,
	PHONE_NUMBER: 1,
	COPY_CODE: 1,
	OTP: 1,
	FLOW: 1,
	VOICE_CALL: 1,
};

const LABELS: Record<WaButton["type"], string> = {
	QUICK_REPLY: "Quick reply",
	URL: "URL",
	PHONE_NUMBER: "Phone number",
	COPY_CODE: "Copy code",
	OTP: "OTP",
	FLOW: "Flow",
	VOICE_CALL: "Voice call",
};

const makeButton = (type: WaButton["type"]): WaButton => {
	switch (type) {
		case "QUICK_REPLY":
			return { type: "QUICK_REPLY", text: "" };
		case "URL":
			return { type: "URL", text: "", url: "" };
		case "PHONE_NUMBER":
			return { type: "PHONE_NUMBER", text: "", phone_number: "" };
		case "COPY_CODE":
			return { type: "COPY_CODE", example: [""] };
		case "OTP":
			return { type: "OTP", otp_type: "COPY_CODE", text: "Copy code" };
		case "FLOW":
			return { type: "FLOW", text: "", flow_action: "navigate" };
		case "VOICE_CALL":
			return { type: "VOICE_CALL", text: "" };
	}
};

export function ButtonsEditor({ value, category, onChange }: Props) {
	const buttons = value.buttons;
	const counts: Record<string, number> = {};
	for (const b of buttons) counts[b.type] = (counts[b.type] ?? 0) + 1;
	const totalAtCap = buttons.length >= 10;

	const update = (idx: number, next: WaButton) => {
		onChange({
			...value,
			buttons: buttons.map((b, i) => (i === idx ? next : b)),
		});
	};

	const remove = (idx: number) => {
		onChange({ ...value, buttons: buttons.filter((_, i) => i !== idx) });
	};

	const add = (type: WaButton["type"]) => {
		onChange({ ...value, buttons: [...buttons, makeButton(type)] });
	};

	const typeDisabled = (type: WaButton["type"]) => {
		if (totalAtCap) return true;
		if ((counts[type] ?? 0) >= CAPS[type]) return true;
		if (type === "OTP" && category !== "AUTHENTICATION") return true;
		return false;
	};

	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between">
				<Label>Buttons</Label>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button disabled={totalAtCap} size="sm" variant="outline">
							<PlusIcon className="size-3.5" />
							Add button
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{(Object.keys(LABELS) as WaButton["type"][]).map((type) => (
							<DropdownMenuItem
								disabled={typeDisabled(type)}
								key={type}
								onClick={() => add(type)}
							>
								{LABELS[type]}
								<span className="ml-auto text-xs text-muted-foreground">
									{counts[type] ?? 0}/{CAPS[type]}
								</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>

			{buttons.length === 0 && (
				<p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
					No buttons yet — add one from the dropdown above.
				</p>
			)}

			<ul className="space-y-2">
				{buttons.map((btn, idx) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: button position is stable within this edit session
					<li className="rounded-md border bg-muted/10 p-3" key={idx}>
						<div className="mb-2 flex items-center justify-between">
							<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
								{LABELS[btn.type]}
							</span>
							<Button
								aria-label="Remove button"
								onClick={() => remove(idx)}
								size="icon"
								variant="ghost"
							>
								<Trash2Icon className="size-3.5" />
							</Button>
						</div>
						<ButtonFields
							category={category}
							onChange={(next) => update(idx, next)}
							value={btn}
						/>
					</li>
				))}
			</ul>
		</div>
	);
}

function ButtonFields({
	value,
	onChange,
	category,
}: {
	value: WaButton;
	onChange: (next: WaButton) => void;
	category?: WaTemplateCategory;
}) {
	switch (value.type) {
		case "QUICK_REPLY":
			return (
				<Input
					maxLength={25}
					onChange={(e) => onChange({ ...value, text: e.target.value })}
					placeholder="Button text"
					value={value.text}
				/>
			);
		case "URL":
			return (
				<div className="space-y-2">
					<Input
						maxLength={25}
						onChange={(e) => onChange({ ...value, text: e.target.value })}
						placeholder="Button text"
						value={value.text}
					/>
					<Input
						onChange={(e) => onChange({ ...value, url: e.target.value })}
						placeholder="https://example.com/orders/{{1}}"
						value={value.url}
					/>
					{/\{\{[^}]+\}\}/.test(value.url) && (
						<Input
							onChange={(e) =>
								onChange({ ...value, example: [e.target.value] })
							}
							placeholder="Sample URL for approval"
							value={value.example?.[0] ?? ""}
						/>
					)}
					{category === "MARKETING" && (
						<>
							<div className="flex items-center gap-2 pt-1">
								<Label className="text-xs text-muted-foreground shrink-0">
									Android App Package
								</Label>
								<span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 leading-none">
									MM API only
								</span>
							</div>
							<Input
								onChange={(e) =>
									onChange({
										...value,
										android_app_package_name: e.target.value || undefined,
									})
								}
								placeholder="com.example.myapp"
								value={value.android_app_package_name ?? ""}
							/>
							<div className="flex items-center gap-2">
								<Label className="text-xs text-muted-foreground shrink-0">
									Android Deep Link URL
								</Label>
								<span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 leading-none">
									MM API only
								</span>
							</div>
							<Input
								onChange={(e) =>
									onChange({
										...value,
										android_deep_link_url: e.target.value || undefined,
									})
								}
								placeholder="myapp://promo/{{1}}"
								value={value.android_deep_link_url ?? ""}
							/>
						</>
					)}
				</div>
			);
		case "PHONE_NUMBER":
			return (
				<div className="space-y-2">
					<Input
						maxLength={25}
						onChange={(e) => onChange({ ...value, text: e.target.value })}
						placeholder="Button text"
						value={value.text}
					/>
					<Input
						onChange={(e) =>
							onChange({ ...value, phone_number: e.target.value })
						}
						placeholder="+141****2671"
						value={value.phone_number}
					/>
				</div>
			);
		case "COPY_CODE":
			return (
				<Input
					onChange={(e) => onChange({ ...value, example: [e.target.value] })}
					placeholder="Sample code (e.g. SAVE20)"
					value={value.example[0] ?? ""}
				/>
			);
		case "OTP":
			return (
				<div className="space-y-2">
					<Select
						onValueChange={(v) =>
							onChange({
								...value,
								otp_type: v as "COPY_CODE" | "ONE_TAP" | "ZERO_TAP",
							})
						}
						value={value.otp_type}
					>
						<SelectTrigger className="w-48">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="COPY_CODE">Copy code</SelectItem>
							<SelectItem value="ONE_TAP">One-tap</SelectItem>
							<SelectItem value="ZERO_TAP">Zero-tap</SelectItem>
						</SelectContent>
					</Select>
					<Input
						onChange={(e) => onChange({ ...value, text: e.target.value })}
						placeholder="Button text (optional)"
						value={value.text ?? ""}
					/>
				</div>
			);
		case "FLOW":
			return (
				<div className="space-y-2">
					<Input
						maxLength={25}
						onChange={(e) => onChange({ ...value, text: e.target.value })}
						placeholder="Button text"
						value={value.text}
					/>
					<Input
						onChange={(e) => onChange({ ...value, flow_id: e.target.value })}
						placeholder="Flow ID"
						value={value.flow_id ?? ""}
					/>
					<Select
						onValueChange={(v) =>
							onChange({
								...value,
								flow_action: v as "navigate" | "data_exchange",
							})
						}
						value={value.flow_action}
					>
						<SelectTrigger className="w-48">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="navigate">Navigate</SelectItem>
							<SelectItem value="data_exchange">Data exchange</SelectItem>
						</SelectContent>
					</Select>
				</div>
			);
		case "VOICE_CALL":
			return (
				<Input
					maxLength={25}
					onChange={(e) => onChange({ ...value, text: e.target.value })}
					placeholder="Button text"
					value={value.text}
				/>
			);
	}
}
