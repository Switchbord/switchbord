"use client";

import type { InboxFlagColor, InboxFlagRule } from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Input } from "@repo/design-system/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import { FlagIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useSettingsOverview } from "./settings-context";

const palette: ReadonlyArray<{
	readonly value: InboxFlagColor;
	readonly label: string;
}> = [
	{ value: "amber", label: "Amber" },
	{ value: "rose", label: "Rose" },
	{ value: "violet", label: "Violet" },
	{ value: "sky", label: "Sky" },
	{ value: "emerald", label: "Emerald" },
];

const colorClass: Record<InboxFlagColor, string> = {
	amber:
		"border-amber-500/30 bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200",
	rose: "border-rose-500/30 bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-200",
	violet:
		"border-violet-500/30 bg-violet-50 text-violet-800 dark:bg-violet-500/10 dark:text-violet-200",
	sky: "border-sky-500/30 bg-sky-50 text-sky-800 dark:bg-sky-500/10 dark:text-sky-200",
	emerald:
		"border-emerald-500/30 bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200",
};

const request = async <T,>(
	method: string,
	body?: Record<string, unknown>,
): Promise<T> => {
	const response = await fetch("/api/settings/inbox-flags", {
		method,
		headers: body ? { "Content-Type": "application/json" } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	});
	const payload = (await response.json().catch(() => ({}))) as T & {
		error?: string;
	};
	if (!response.ok)
		throw new Error(payload.error ?? `request_failed_${response.status}`);
	return payload;
};

export const InboxFlagsSettings = () => {
	const { currentRole } = useSettingsOverview();
	const canManage = currentRole === "owner" || currentRole === "admin";
	const [rules, setRules] = useState<InboxFlagRule[]>([]);
	const [matchText, setMatchText] = useState("");
	const [color, setColor] = useState<InboxFlagColor>("amber");
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		void request<{ rules: InboxFlagRule[] }>("GET")
			.then(({ rules: nextRules }) => setRules(nextRules))
			.catch(() => setError("Could not load inbox flags."))
			.finally(() => setLoading(false));
	}, []);

	const create = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!matchText.trim() || saving) return;
		setSaving(true);
		setError(null);
		try {
			const { rule } = await request<{ rule: InboxFlagRule }>("POST", {
				matchText: matchText.trim(),
				color,
			});
			setRules((current) => [...current, rule]);
			setMatchText("");
		} catch {
			setError("Could not create the inbox flag.");
		} finally {
			setSaving(false);
		}
	};

	const update = async (ruleId: string, patch: Record<string, unknown>) => {
		setError(null);
		try {
			const { rule } = await request<{ rule: InboxFlagRule }>("PATCH", {
				ruleId,
				...patch,
			});
			setRules((current) =>
				current.map((item) => (item.id === ruleId ? rule : item)),
			);
		} catch {
			setError("Could not update the inbox flag.");
		}
	};

	const remove = async (ruleId: string) => {
		setError(null);
		try {
			await request("DELETE", { ruleId });
			setRules((current) => current.filter((item) => item.id !== ruleId));
		} catch {
			setError("Could not delete the inbox flag.");
		}
	};

	return (
		<div className="space-y-6">
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						<FlagIcon className="size-5 text-muted-foreground" />
						Inbox flags
					</CardTitle>
					<CardDescription>
						Flag a conversation when an inbound chat contains a configured
						phrase. A flag stays active through later messages until an operator
						explicitly unflags it; matching a later chat can activate it again.
						Active flags are moved to the top of the inbox.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-5">
					{canManage ? (
						<form
							className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem_auto]"
							onSubmit={create}
						>
							<Input
								aria-label="Chat contains"
								placeholder="Chat contains…"
								maxLength={500}
								value={matchText}
								onChange={(event) => setMatchText(event.target.value)}
								disabled={saving}
							/>
							<Select
								value={color}
								onValueChange={(value) => setColor(value as InboxFlagColor)}
							>
								<SelectTrigger aria-label="Flag color">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{palette.map((option) => (
										<SelectItem key={option.value} value={option.value}>
											{option.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<Button type="submit" disabled={saving || !matchText.trim()}>
								Add flag
							</Button>
						</form>
					) : (
						<p className="text-sm text-muted-foreground">
							Only workspace owners and admins can manage inbox flags.
						</p>
					)}
					<p className="text-xs text-muted-foreground">
						Behavior: <strong>Send to top</strong>
					</p>
					{error ? (
						<p className="text-sm text-destructive" role="alert">
							{error}
						</p>
					) : null}
					{loading ? (
						<p className="text-sm text-muted-foreground">Loading flags…</p>
					) : null}
					{!loading && rules.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No inbox flags configured.
						</p>
					) : null}
					<div className="space-y-2">
						{rules.map((rule) => (
							<div
								key={rule.id}
								className="flex flex-wrap items-center gap-3 rounded-lg border border-border/70 p-3"
							>
								<Badge variant="outline" className={colorClass[rule.color]}>
									{rule.color}
								</Badge>
								{canManage ? (
									<Input
										className="min-w-48 flex-1"
										defaultValue={rule.matchText}
										maxLength={500}
										aria-label={`Chat contains ${rule.matchText}`}
										onBlur={(event) => {
											const next = event.target.value.trim();
											if (next && next !== rule.matchText)
												void update(rule.id, { matchText: next });
										}}
									/>
								) : (
									<span className="min-w-0 flex-1 break-words text-sm">
										Chat contains “{rule.matchText}”
									</span>
								)}
								{canManage ? (
									<>
										<Select
											value={rule.color}
											onValueChange={(color) => void update(rule.id, { color })}
										>
											<SelectTrigger
												className="w-28"
												aria-label={`Color for ${rule.matchText}`}
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{palette.map((option) => (
													<SelectItem key={option.value} value={option.value}>
														{option.label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<Switch
											checked={rule.isActive}
											onCheckedChange={(isActive) =>
												void update(rule.id, { isActive })
											}
											aria-label={`Enable ${rule.matchText}`}
										/>
										<Button
											type="button"
											size="icon"
											variant="ghost"
											aria-label={`Delete ${rule.matchText}`}
											onClick={() => void remove(rule.id)}
										>
											<Trash2Icon className="size-4" />
										</Button>
									</>
								) : null}
							</div>
						))}
					</div>
				</CardContent>
			</Card>
		</div>
	);
};
