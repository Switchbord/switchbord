"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type { HeaderTextComponent, ParameterFormat } from "@repo/domain";
import { PlusIcon } from "lucide-react";
import { useRef } from "react";

interface Props {
	value: HeaderTextComponent;
	parameterFormat?: ParameterFormat;
	onChange: (next: HeaderTextComponent) => void;
}

const MAX = 60;

export function HeaderTextEditor({
	value,
	parameterFormat = "POSITIONAL",
	onChange,
}: Props) {
	const ref = useRef<HTMLTextAreaElement>(null);

	const insertVariable = () => {
		const token = parameterFormat === "NAMED" ? "{{variable_name}}" : "{{1}}";
		const el = ref.current;
		const current = value.text ?? "";
		if (!el) {
			onChange({ ...value, text: `${current}${token}` });
			return;
		}
		const start = el.selectionStart ?? current.length;
		const end = el.selectionEnd ?? current.length;
		const next = current.slice(0, start) + token + current.slice(end);
		onChange({ ...value, text: next });
	};

	const exampleText =
		value.example?.header_text?.[0] ??
		value.example?.header_text_named_params?.[0]?.example ??
		"";

	const hasVariable = /\{\{[^}]+\}\}/.test(value.text ?? "");

	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between">
				<Label htmlFor="header-text">Header text</Label>
				<span className="text-xs text-muted-foreground">
					{value.text?.length ?? 0}/{MAX}
				</span>
			</div>
			<Textarea
				id="header-text"
				maxLength={MAX}
				onChange={(e) => onChange({ ...value, text: e.target.value })}
				placeholder="Hello {{1}}!"
				ref={ref}
				rows={2}
				value={value.text ?? ""}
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
					Header TEXT supports at most 1 variable.
				</span>
			</div>
			{hasVariable && (
				<div className="space-y-1">
					<Label htmlFor="header-example">Sample value for review</Label>
					<Input
						id="header-example"
						onChange={(e) => {
							const ex = e.target.value;
							if (parameterFormat === "NAMED") {
								const m = (value.text ?? "").match(/\{\{([a-z0-9_]+)\}\}/);
								const name = m?.[1] ?? "variable_name";
								onChange({
									...value,
									example: {
										header_text_named_params: [
											{ param_name: name, example: ex },
										],
									},
								});
							} else {
								onChange({
									...value,
									example: { header_text: [ex] },
								});
							}
						}}
						placeholder="Alice"
						value={exampleText}
					/>
				</div>
			)}
		</div>
	);
}
