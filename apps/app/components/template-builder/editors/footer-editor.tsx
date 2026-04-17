"use client";

import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import type { FooterComponent } from "@repo/domain";

interface Props {
	value: FooterComponent;
	onChange: (next: FooterComponent) => void;
}

const MAX = 60;

export function FooterEditor({ value, onChange }: Props) {
	const hasVariable = /\{\{[^}]+\}\}/.test(value.text ?? "");

	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between">
				<Label htmlFor="footer-text">Footer</Label>
				<span className="text-xs text-muted-foreground">
					{value.text?.length ?? 0}/{MAX}
				</span>
			</div>
			<Input
				id="footer-text"
				maxLength={MAX}
				onChange={(e) => onChange({ ...value, text: e.target.value })}
				placeholder="Reply STOP to unsubscribe"
				value={value.text ?? ""}
			/>
			{hasVariable ? (
				<p className="text-xs text-destructive">
					Footer cannot contain variables. Remove the {`{{ }}`} token.
				</p>
			) : (
				<p className="text-xs text-muted-foreground">
					Plain text only — no variables allowed.
				</p>
			)}
		</div>
	);
}
