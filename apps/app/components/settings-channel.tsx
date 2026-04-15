"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldTitle,
} from "@repo/design-system/components/ui/field";
import { Input } from "@repo/design-system/components/ui/input";
import { Switch } from "@repo/design-system/components/ui/switch";
import type { SettingsOverview } from "@repo/domain";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { ProviderSecretsPanel } from "./provider-secrets-panel";
import { useSettingsOverview } from "./settings-context";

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

export const SettingsChannelSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const router = useRouter();
	const [channelForm, setChannelForm] = useState({
		displayName: overview.channel.displayName,
		isActive: overview.channel.isActive,
		phoneNumberId: overview.channel.phoneNumberId,
		wabaId: overview.channel.wabaId,
		phoneNumberE164: overview.channel.phoneNumberE164,
	});
	const [saveStatus, setSaveStatus] = useState<SaveState>({ kind: "idle" });
	const [, startTransition] = useTransition();

	const applyOverview = (nextOverview: SettingsOverview) => {
		setOverview(nextOverview);
		setChannelForm({
			displayName: nextOverview.channel.displayName,
			isActive: nextOverview.channel.isActive,
			phoneNumberId: nextOverview.channel.phoneNumberId,
			wabaId: nextOverview.channel.wabaId,
			phoneNumberE164: nextOverview.channel.phoneNumberE164,
		});
	};

	const handleChannelSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSaveStatus({ kind: "saving", message: "Saving…" });

		startTransition(() => {
			void fetch("/api/settings/channel", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(channelForm),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "save_failed");
					}
					applyOverview(body.overview);
					setSaveStatus({
						kind: "saved",
						message: "Channel settings updated.",
					});
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "Something went wrong.";
					setSaveStatus({
						kind: "error",
						message: errorCode,
					});
				});
		});
	};

	return (
		<>
			<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
				<div className="mb-6 space-y-1">
					<h2 className="text-xl font-semibold tracking-tight">
						Channel controls
					</h2>
					<p className="text-sm text-muted-foreground">
						Manage the active WhatsApp channel surfaced in the operator app.
					</p>
				</div>
				<div className="space-y-6 flex flex-col">
					<form className="flex flex-col gap-5" onSubmit={handleChannelSubmit}>
						<div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
							<p className="font-semibold mb-1">⚠️ Before saving credentials</p>
							<p>
								Your System User must be assigned to this WhatsApp Business
								Account in Meta Business Suite before validation will work:
							</p>
							<ol className="mt-2 list-decimal list-inside space-y-1">
								<li>Business Settings → Accounts → WhatsApp Accounts</li>
								<li>Select your WABA → Settings → Assigned system users</li>
								<li>
									Add your System User with <strong>Full control</strong>
								</li>
							</ol>
							<p className="mt-2">
								Without this step, validation fails with error 190 even with a
								valid token.
							</p>
						</div>
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="channel-display-name">
									Display name
								</FieldLabel>
								<Input
									id="channel-display-name"
									onChange={(event) =>
										setChannelForm((current) => ({
											...current,
											displayName: event.target.value,
										}))
									}
									value={channelForm.displayName}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="channel-phone-number-id">
									Phone Number ID
								</FieldLabel>
								<Input
									id="channel-phone-number-id"
									onChange={(event) =>
										setChannelForm((current) => ({
											...current,
											phoneNumberId: event.target.value,
										}))
									}
									placeholder="1035860172949802"
									value={channelForm.phoneNumberId}
								/>
								<FieldDescription>
									15-digit numeric ID from: Meta Business Suite → Business
									Settings → WhatsApp Accounts → [WABA] → Phone Numbers tab. NOT
									the display number (+1...)
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="channel-waba-id">WABA ID</FieldLabel>
								<Input
									id="channel-waba-id"
									onChange={(event) =>
										setChannelForm((current) => ({
											...current,
											wabaId: event.target.value,
										}))
									}
									placeholder="123456789012345"
									value={channelForm.wabaId}
								/>
								<FieldDescription>
									15-digit numeric Account ID from: Meta Business Suite →
									Business Settings → Accounts → WhatsApp Accounts
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="channel-phone">Display phone</FieldLabel>
								<Input
									id="channel-phone"
									onChange={(event) =>
										setChannelForm((current) => ({
											...current,
											phoneNumberE164: event.target.value,
										}))
									}
									placeholder="+393****4993"
									value={channelForm.phoneNumberE164}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="channel-provider">Provider</FieldLabel>
								<Input
									disabled
									id="channel-provider"
									value={overview.channel.provider}
								/>
							</Field>
							<Field orientation="horizontal">
								<Switch
									checked={channelForm.isActive}
									onCheckedChange={(checked) =>
										setChannelForm((current) => ({
											...current,
											isActive: checked,
										}))
									}
								/>
								<FieldContent>
									<FieldTitle>Channel active</FieldTitle>
									<FieldDescription>
										Inactive channels stay visible but should not be used for
										dispatch.
									</FieldDescription>
								</FieldContent>
							</Field>
						</FieldGroup>
						<div className="flex items-center justify-between gap-3">
							<div className="flex flex-wrap items-center gap-2">
								{overview.channel.qualityRating ? (
									<Badge variant="secondary">
										Quality {overview.channel.qualityRating}
									</Badge>
								) : null}
								{overview.channel.throughputTier ? (
									<Badge variant="outline">
										Tier {overview.channel.throughputTier}
									</Badge>
								) : null}
							</div>
							<Button type="submit">Save channel mapping</Button>
						</div>
						<SaveStatus status={saveStatus} />
					</form>
				</div>
			</section>

			{/* Provider readiness / onboarding checklist */}
			<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
				<div className="mb-6 space-y-1">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="space-y-1">
							<h2 className="text-xl font-semibold tracking-tight">
								WhatsApp provider readiness
							</h2>
							<p className="text-sm text-muted-foreground">
								Connection progress for the workspace-managed provider
								credentials and webhook verification path.
							</p>
						</div>
						<Badge
							variant={overview.onboarding.complete ? "secondary" : "outline"}
						>
							{overview.onboarding.completedCount}/
							{overview.onboarding.totalCount} complete
						</Badge>
					</div>
				</div>
				<div className="space-y-6 flex flex-col grid gap-3 md:grid-cols-2 xl:grid-cols-3">
					{overview.onboarding.checklist.map((item) => (
						<div
							className="rounded-xl border border-border/70 p-4"
							key={item.id}
						>
							<div className="flex items-center justify-between gap-3">
								<div className="font-medium">{item.label}</div>
								<Badge variant={item.complete ? "secondary" : "outline"}>
									{item.complete ? "done" : "pending"}
								</Badge>
							</div>
							<p className="mt-2 text-sm text-muted-foreground">
								{item.description}
							</p>
						</div>
					))}
				</div>
			</section>

			<ProviderSecretsPanel
				onOverviewChange={applyOverview}
				overview={overview}
			/>
		</>
	);
};
