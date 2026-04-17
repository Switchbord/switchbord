"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import type { BodyComponent, ParameterFormat } from "@repo/domain";
import {
	BoldIcon,
	ItalicIcon,
	PlusIcon,
	StrikethroughIcon,
} from "lucide-react";
import { useRef } from "react";

interface Props {
	value: BodyComponent;
	parameterFormat: ParameterFormat;
	onChange: (next: BodyComponent) => void;
}

const MAX = 1024;

type WrapMarker = "*" | "_" | "~" | "```";

export function BodyEditor({ value, parameterFormat, onChange }: Props) {
	const ref = useRef<HTMLTextAreaElement>(null);

	const withSelection = (
		mutate: (
			text: string,
			start: number,
			end: number,
		) => {
			text: string;
			selectionStart: number;
			selectionEnd: number;
		},
	) => {
		const el = ref.current;
		const current = value.text ?? "";
		const start = el?.selectionStart ?? current.length;
		const end = el?.selectionEnd ?? current.length;
		const { text, selectionStart, selectionEnd } = mutate(current, start, end);
		onChange({ ...value, text });
		// Restore selection after React re-render.
		requestAnimationFrame(() => {
			if (el) {
				el.focus();
				el.setSelectionRange(selectionStart, selectionEnd);
			}
		});
	};

	const insertVariable = () => {
		const positional = (value.text?.match(/\{\{(\d+)\}\}/g) ?? []).length + 1;
		const token =
			parameterFormat === "NAMED" ? "{{variable_name}}" : `{{${positional}}}`;
		withSelection((text, s, e) => {
			const next = text.slice(0, s) + token + text.slice(e);
			const pos = s + token.length;
			return { text: next, selectionStart: pos, selectionEnd: pos };
		});
	};

	const wrap = (marker: WrapMarker) => {
		withSelection((text, s, e) => {
			if (s === e) {
				const next = text.slice(0, s) + marker + marker + text.slice(e);
				const pos = s + marker.length;
				return { text: next, selectionStart: pos, selectionEnd: pos };
			}
			const selected = text.slice(s, e);
			const next =
				text.slice(0, s) + marker + selected + marker + text.slice(e);
			return {
				text: next,
				selectionStart: s + marker.length,
				selectionEnd: e + marker.length,
			};
		});
	};

	// Detect variables for the example block.
	const positionalVars = Array.from(
		new Set(
			[...(value.text ?? "").matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1]),
		),
	).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
	const namedVars = Array.from(
		new Set(
			[...(value.text ?? "").matchAll(/\{\{([a-z][a-z0-9_]*)\}\}/g)].map(
				(m) => m[1],
			),
		),
	);

	const positionalExamples = value.example?.body_text?.[0] ?? [];
	const namedExamples = value.example?.body_text_named_params ?? [];

	const hasVariables =
		parameterFormat === "POSITIONAL"
			? positionalVars.length > 0
			: namedVars.length > 0;

	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between">
				<Label htmlFor="body-text">Body</Label>
				<span className="text-xs text-muted-foreground">
					{value.text?.length ?? 0}/{MAX}
				</span>
			</div>
			<Textarea
				id="body-text"
				maxLength={MAX}
				onChange={(e) => onChange({ ...value, text: e.target.value })}
				placeholder="Hello, your order {{1}} has been shipped."
				ref={ref}
				rows={8}
				value={value.text ?? ""}
			/>
			<div className="flex flex-wrap items-center gap-2">
				<Button
					onClick={insertVariable}
					size="sm"
					type="button"
					variant="outline"
				>
					<PlusIcon className="size-3.5" />
					Variable
				</Button>
				<div className="mx-1 h-5 w-px bg-border" />
				<Button
					onClick={() => wrap("*")}
					size="sm"
					title="Bold (*text*)"
					type="button"
					variant="outline"
				>
					<BoldIcon className="size-3.5" />
				</Button>
				<Button
					onClick={() => wrap("_")}
					size="sm"
					title="Italic (_text_)"
					type="button"
					variant="outline"
				>
					<ItalicIcon className="size-3.5" />
				</Button>
				<Button
					onClick={() => wrap("~")}
					size="sm"
					title="Strike (~text~)"
					type="button"
					variant="outline"
				>
					<StrikethroughIcon className="size-3.5" />
				</Button>
				<Button
					onClick={() => wrap("```")}
					size="sm"
					title="Monospace (```text```)"
					type="button"
					variant="outline"
				>
					<span className="font-mono text-xs">{`{ }`}</span>
				</Button>
			</div>

			{hasVariables && (
				<div className="space-y-2 rounded-md border bg-muted/20 p-3">
					<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Sample values (required for approval)
					</p>
					{parameterFormat === "POSITIONAL"
						? positionalVars.map((n, idx) => (
								<div key={n} className="flex items-center gap-2">
									<span className="w-12 font-mono text-xs text-amber-600">{`{{${n}}}`}</span>
									<Input
										onChange={(e) => {
											const examples = [...positionalExamples];
											examples[idx] = e.target.value;
											onChange({
												...value,
												example: { body_text: [examples] },
											});
										}}
										placeholder={`Example for {{${n}}}`}
										value={positionalExamples[idx] ?? ""}
									/>
								</div>
							))
						: namedVars.map((name) => {
								const existing = namedExamples.find(
									(p) => p.param_name === name,
								);
								return (
									<div key={name} className="flex items-center gap-2">
										<span className="w-32 truncate font-mono text-xs text-amber-600">
											{`{{${name}}}`}
										</span>
										<Input
											onChange={(e) => {
												const others = namedExamples.filter(
													(p) => p.param_name !== name,
												);
												onChange({
													...value,
													example: {
														body_text_named_params: [
															...others,
															{ param_name: name, example: e.target.value },
														],
													},
												});
											}}
											placeholder={`Example for ${name}`}
											value={existing?.example ?? ""}
										/>
									</div>
								);
							})}
				</div>
			)}
		</div>
	);
}
