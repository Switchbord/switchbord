"use client";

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
import { Loader2 } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

const toSlug = (value: string) =>
	value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 48) || "workspace";

export type CreateWorkspaceFormLabels = {
	cardTitle: string;
	cardDescription: string;
	nameLabel: string;
	namePlaceholder: string;
	slugLabel: string;
	timezoneLabel: string;
	nameValidationError: string;
	fallbackError: string;
	networkError: string;
	creating: string;
	submit: string;
};

const defaultLabels: CreateWorkspaceFormLabels = {
	cardTitle: "Workspace details",
	cardDescription: "Choose a name for your workspace. You can change it later.",
	nameLabel: "Workspace name",
	namePlaceholder: "My Company",
	slugLabel: "Slug",
	timezoneLabel: "Timezone",
	nameValidationError: "Workspace name must be 2-64 characters.",
	fallbackError: "Something went wrong.",
	networkError: "Network error. Please try again.",
	creating: "Creating…",
	submit: "Create Workspace",
};

export const CreateWorkspaceForm = ({
	redirectTo = "/welcome",
	labels = defaultLabels,
}: {
	readonly redirectTo?: string;
	readonly labels?: CreateWorkspaceFormLabels;
}) => {
	const router = useRouter();
	const [name, setName] = useState("");
	const [timezone, setTimezone] = useState(
		() => Intl.DateTimeFormat().resolvedOptions().timeZone,
	);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const slug = useMemo(() => toSlug(name), [name]);

	const timezones = useMemo(() => {
		try {
			return Intl.supportedValuesOf("timeZone");
		} catch {
			return ["UTC"];
		}
	}, []);

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setError(null);

		const trimmed = name.trim();
		if (trimmed.length < 2 || trimmed.length > 64) {
			setError(labels.nameValidationError);
			return;
		}

		setLoading(true);

		try {
			const res = await fetch("/api/workspaces", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: trimmed, timezone }),
			});

			if (!res.ok) {
				const data = (await res.json()) as { error?: string };
				setError(data.error ?? labels.fallbackError);
				return;
			}

			const result = (await res.json()) as {
				workspace?: { id: string };
			};

			// Switch to the newly created workspace so the cookie is set
			if (result.workspace?.id) {
				await fetch("/api/workspaces/switch", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ workspaceId: result.workspace.id }),
				}).catch(() => {
					// Non-critical — the resolver will fall back to memberships[0]
				});
			}

			router.push(redirectTo as Route);
			router.refresh();
		} catch {
			setError(labels.networkError);
		} finally {
			setLoading(false);
		}
	};

	return (
		<Card className="border-border/70">
			<CardHeader>
				<CardTitle>{labels.cardTitle}</CardTitle>
				<CardDescription>{labels.cardDescription}</CardDescription>
			</CardHeader>
			<CardContent>
				<form onSubmit={handleSubmit} className="flex flex-col gap-4">
					<div className="flex flex-col gap-1.5">
						<label
							htmlFor="workspace-name"
							className="text-sm font-medium text-foreground"
						>
							{labels.nameLabel}
						</label>
						<Input
							id="workspace-name"
							type="text"
							required
							minLength={2}
							maxLength={64}
							placeholder={labels.namePlaceholder}
							value={name}
							onChange={(e) => setName(e.target.value)}
							disabled={loading}
							autoFocus
						/>
						{name.trim().length > 0 && (
							<p className="text-xs text-muted-foreground">
								{labels.slugLabel}: <span className="font-mono">{slug}</span>
							</p>
						)}
					</div>

					<div className="flex flex-col gap-1.5">
						<label
							htmlFor="workspace-timezone"
							className="text-sm font-medium text-foreground"
						>
							{labels.timezoneLabel}
						</label>
						<Select
							value={timezone}
							onValueChange={setTimezone}
							disabled={loading}
						>
							<SelectTrigger id="workspace-timezone" className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{timezones.map((tz) => (
									<SelectItem key={tz} value={tz}>
										{tz}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					{error && (
						<p className="text-sm text-destructive" role="alert">
							{error}
						</p>
					)}

					<Button type="submit" disabled={loading} className="w-full">
						{loading ? (
							<>
								<Loader2 className="mr-2 size-4 animate-spin" />{" "}
								{labels.creating}
							</>
						) : (
							labels.submit
						)}
					</Button>
				</form>
			</CardContent>
		</Card>
	);
};
