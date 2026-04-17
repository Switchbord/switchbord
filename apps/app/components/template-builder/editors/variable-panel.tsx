"use client";

import { Input } from "@repo/design-system/components/ui/input";

interface Props {
	variableTokens: string[];
	values: Record<string, string>;
	onChange: (next: Record<string, string>) => void;
}

export function VariablePanel({ variableTokens, values, onChange }: Props) {
	if (variableTokens.length === 0) return null;

	return (
		<div className="space-y-2 border-t p-3">
			<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
				Variable values
			</p>
			{variableTokens.map((token) => (
				<div className="flex items-center gap-2" key={token}>
					<span className="w-14 truncate font-mono text-xs text-amber-600">
						{`{{${token}}}`}
					</span>
					<Input
						className="h-8 text-xs"
						onChange={(e) => onChange({ ...values, [token]: e.target.value })}
						placeholder={`Value for ${token}`}
						value={values[token] ?? ""}
					/>
				</div>
			))}
		</div>
	);
}
