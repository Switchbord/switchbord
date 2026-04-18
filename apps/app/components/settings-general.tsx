"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import type { SettingsOverview } from "@repo/domain";
import { useRouter } from "next/navigation";
import {
	type FormEvent,
	useEffect,
	useMemo,
	useState,
	useTransition,
} from "react";
import { useSettingsOverview } from "./settings-context";
import { WorkspaceLogoUpload } from "./workspace-logo-upload";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const SaveStatus = ({ status }: { status: SaveState }) => {
	if (status.kind === "idle") {
		return null;
	}
	return <p className={saveMessageClassName(status)}>{status.message}</p>;
};

const friendlySaveError = (errorCode: string) => {
	switch (errorCode) {
		case "workspace_slug_taken":
			return "This workspace slug is already in use. Choose a different slug.";
		case "slug_invalid":
			return "Slug must use lowercase letters, numbers, and hyphens only.";
		default:
			return errorCode;
	}
};

export const SettingsGeneralSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const router = useRouter();
	const [workspaceForm, setWorkspaceForm] = useState({
		name: overview.workspace.name,
		slug: overview.workspace.slug,
		locale: overview.workspace.locale,
		timezone: overview.workspace.timezone,
	});
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
	const [currentLogoUrl, setCurrentLogoUrl] = useState<string | null>(null);
	const [, startTransition] = useTransition();

	// Fetch existing logo URL so the preview shows the current logo on page load
	useEffect(() => {
		void fetch("/api/settings/workspace/logo")
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as {
					logo_url?: string | null;
					logo_thumb_url?: string | null;
				};
				if (data.logo_url) setCurrentLogoUrl(data.logo_url);
			})
			.catch(() => {
				// Silently ignore — the upload component will show initials
			});
	}, []);

	const timezoneOptions = useMemo(() => {
		try {
			return Intl.supportedValuesOf("timeZone");
		} catch {
			return ["UTC"];
		}
	}, []);

	const handleWorkspaceSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveStatus({ kind: "saving", message: "Saving…" });

		startTransition(() => {
			void fetch("/api/settings/workspace", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(workspaceForm),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "save_failed");
					}
					setOverview(body.overview);
					setWorkspaceForm({
						name: body.overview.workspace.name,
						slug: body.overview.workspace.slug,
						locale: body.overview.workspace.locale,
						timezone: body.overview.workspace.timezone,
					});
					setSaveStatus({
						kind: "saved",
						message: "Workspace profile updated.",
					});
					router.refresh();
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "Something went wrong.";
					setSaveStatus({
						kind: "error",
						message: friendlySaveError(errorCode),
					});
				});
		});
	};

	return (
		<div className="mx-auto w-full max-w-4xl space-y-8">
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Workspace profile
					</CardTitle>
					<CardDescription>
						Operator-facing identity for this workspace.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						className="flex flex-col gap-6"
						onSubmit={handleWorkspaceSubmit}
					>
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="workspace-name">Name</FieldLabel>
								<Input
									id="workspace-name"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											name: event.target.value,
										}))
									}
									value={workspaceForm.name}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="workspace-slug">Slug</FieldLabel>
								<Input
									id="workspace-slug"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											slug: event.target.value,
										}))
									}
									placeholder="workspace-slug"
									value={workspaceForm.slug}
								/>
								<FieldDescription>
									Used by URLs and workspace identity.
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="workspace-locale">Locale</FieldLabel>
								<Input
									id="workspace-locale"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											locale: event.target.value,
										}))
									}
									placeholder="en"
									value={workspaceForm.locale}
								/>
								<FieldDescription>
									BCP-47 locale (for example en, en-GB, it-IT).
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="workspace-timezone">Timezone</FieldLabel>
								<Input
									id="workspace-timezone"
									list="workspace-timezone-options"
									onChange={(event) =>
										setWorkspaceForm((current) => ({
											...current,
											timezone: event.target.value,
										}))
									}
									placeholder="Europe/Rome"
									value={workspaceForm.timezone}
								/>
								<datalist id="workspace-timezone-options">
									{timezoneOptions.map((timezone) => (
										<option key={timezone} value={timezone} />
									))}
								</datalist>
							</Field>
						</FieldGroup>
						<div className="flex items-center justify-end gap-3">
							<SaveStatus status={saveStatus} />
							<Button type="submit">Save workspace</Button>
						</div>
					</form>
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base font-semibold tracking-tight">
						Workspace logo
					</CardTitle>
					<CardDescription>
						Shown in the operator app and exported assets.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<WorkspaceLogoUpload
						currentLogoUrl={currentLogoUrl}
						workspaceName={overview.workspace.name}
						size="md"
						onUpload={(logoUrl) => setCurrentLogoUrl(logoUrl)}
						onRemove={() => setCurrentLogoUrl(null)}
					/>
				</CardContent>
			</Card>
		</div>
	);
};
