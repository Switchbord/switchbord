"use client";

import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type {
	BodyComponent,
	CallPermissionRequestComponent,
	WaComponent,
} from "@repo/domain";
import { PhoneIncoming } from "lucide-react";

// ---------------------------------------------------------------------------
// Call Permission Request template shape helpers (BORD-365)
// ---------------------------------------------------------------------------

export interface CallPermissionState {
	body: BodyComponent;
	callPermission: CallPermissionRequestComponent;
}

export function buildCallPermissionComponents(
	state: CallPermissionState,
): WaComponent[] {
	return [state.body, state.callPermission];
}

export function callPermissionStateFromComponents(
	components: WaComponent[],
): CallPermissionState {
	const body = (components.find((c) => c.type === "BODY") as BodyComponent) ?? {
		type: "BODY",
		text: "We'd like to reach out to you by phone to assist with your request.",
	};
	const callPermission = (components.find(
		(c) => c.type === "CALL_PERMISSION_REQUEST",
	) as CallPermissionRequestComponent) ?? {
		type: "CALL_PERMISSION_REQUEST",
		text: "Tap to allow us to call you",
	};
	return { body, callPermission };
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
	components: WaComponent[];
	onChange: (next: WaComponent[]) => void;
}

const BODY_MAX = 1024;
const BUTTON_LABEL_MAX = 25;

// ---------------------------------------------------------------------------
// CallPermissionEditor
// ---------------------------------------------------------------------------

export function CallPermissionEditor({ components, onChange }: Props) {
	const state = callPermissionStateFromComponents(components);

	const update = (partial: Partial<CallPermissionState>) => {
		const next: CallPermissionState = { ...state, ...partial };
		onChange(buildCallPermissionComponents(next));
	};

	return (
		<div className="space-y-5">
			{/* Body — explain why you want to call */}
			<div className="space-y-1.5">
				<div className="flex items-center justify-between">
					<Label htmlFor="cpr-body">Body text</Label>
					<span className="text-xs text-muted-foreground">
						{state.body.text.length}/{BODY_MAX}
					</span>
				</div>
				<Textarea
					id="cpr-body"
					maxLength={BODY_MAX}
					onChange={(e) =>
						update({ body: { ...state.body, text: e.target.value } })
					}
					placeholder="We'd like to reach out to you by phone to assist with your request."
					rows={4}
					value={state.body.text}
				/>
			</div>

			{/* Call permission button label */}
			<div className="space-y-1.5">
				<div className="flex items-center justify-between">
					<Label htmlFor="cpr-btn-label">Call permission button label</Label>
					<span className="text-xs text-muted-foreground">
						{state.callPermission.text.length}/{BUTTON_LABEL_MAX}
					</span>
				</div>
				<Input
					id="cpr-btn-label"
					maxLength={BUTTON_LABEL_MAX}
					onChange={(e) =>
						update({
							callPermission: {
								...state.callPermission,
								text: e.target.value,
							},
						})
					}
					placeholder="Tap to allow us to call you"
					value={state.callPermission.text}
				/>
				<p className="text-xs text-muted-foreground">
					This is the label on the call permission button shown to the
					recipient.
				</p>
			</div>

			{/* Mini preview */}
			<div className="rounded-md border bg-muted/20 p-3 space-y-2">
				<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Preview
				</p>
				<div className="rounded-[10px] bg-white shadow-sm border max-w-[240px]">
					<div className="px-3 py-2 text-[13px] text-[#111B21] leading-[18px]">
						{state.body.text || (
							<span className="text-muted-foreground italic">Body text…</span>
						)}
					</div>
					<div className="flex h-9 items-center justify-center gap-1.5 border-t border-[#E9EDEF]">
						<PhoneIncoming className="size-3.5 text-[#00A5F4]" />
						<span className="text-[13px] font-medium text-[#00A5F4]">
							{state.callPermission.text || "Tap to allow us to call you"}
						</span>
					</div>
				</div>
			</div>
		</div>
	);
}
