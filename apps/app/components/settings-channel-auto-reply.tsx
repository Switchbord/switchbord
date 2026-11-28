"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import type { SettingsOverview } from "@repo/domain";
import { InfoIcon, Loader2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import {
	CHANNEL_SECTION_IDS,
	SettingsChannelSectionCard,
} from "./settings-channel-section-card";
import { useSettingsOverview } from "./settings-context";

type AutoReplyMode = "off" | "draft" | "auto_send";
type SelectableAutoReplyMode = Exclude<AutoReplyMode, "auto_send">;

interface AiAgentSummary {
	readonly id: string;
	readonly name: string;
	/** From GET /api/agents; only active agents can be assigned. */
	readonly is_active?: boolean | null;
}

export type ChannelFieldUpdate = {
	readonly field: string;
	readonly value: string | boolean;
};

const AUTO_REPLY_MODES: ReadonlyArray<{
	readonly value: SelectableAutoReplyMode;
	readonly labelKey: "modes.off.label" | "modes.draft.label";
	readonly subtitleKey: "modes.off.subtitle" | "modes.draft.subtitle";
}> = [
	{
		value: "off",
		labelKey: "modes.off.label",
		subtitleKey: "modes.off.subtitle",
	},
	{
		value: "draft",
		labelKey: "modes.draft.label",
		subtitleKey: "modes.draft.subtitle",
	},
] as const;

const AUTO_REPLY_MODE_KEY_BY_VALUE = Object.fromEntries(
	AUTO_REPLY_MODES.map((mode) => [mode.value, mode]),
) as Record<SelectableAutoReplyMode, (typeof AUTO_REPLY_MODES)[number]>;

const NO_AGENT_VALUE = "__none__";

type SaveState =
	| { readonly kind: "idle" | "saving" | "saved" }
	| { readonly kind: "error"; readonly code: string };

/**
 * Step 4: reply mode + agent, saved together in ONE request. The route
 * validates both and writes them in a single channel update, so a failure
 * leaves the previous settings in place (nothing half-saved).
 */
export const AutoReplySection = ({
	step,
	saveChannelFields,
}: {
	readonly step: number;
	readonly saveChannelFields: (
		updates: readonly ChannelFieldUpdate[],
	) => Promise<SettingsOverview>;
}) => {
	const { overview } = useSettingsOverview();
	const t = useTranslations("settings.channel.autoReply");

	// Existing `auto_send` rows are treated as draft-only by the worker while
	// the safety policy is blocked. Surface them as `draft` instead of `off` so
	// operators do not see a misleading disabled state while drafts may still be
	// generated.
	const savedMode = overview.channel.autoReplyMode;
	const initialMode: SelectableAutoReplyMode =
		savedMode === "draft" || savedMode === "auto_send" ? "draft" : "off";

	const [mode, setMode] = useState<SelectableAutoReplyMode>(initialMode);
	const [agentId, setAgentId] = useState<string>(
		overview.channel.autoReplyAgentId ?? NO_AGENT_VALUE,
	);
	const [agents, setAgents] = useState<readonly AiAgentSummary[]>([]);
	const [agentsLoaded, setAgentsLoaded] = useState(false);
	const [agentsEndpointMissing, setAgentsEndpointMissing] = useState(false);
	/** The list could not be read (non-404 error, bad body, network). */
	const [agentsReadError, setAgentsReadError] = useState<string | null>(null);
	const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });

	// Load agents (graceful 404 handling — endpoint may not exist yet)
	useEffect(() => {
		let cancelled = false;
		const run = async () => {
			try {
				const response = await fetch("/api/agents", { cache: "no-store" });
				if (response.status === 404) {
					if (!cancelled) {
						setAgentsEndpointMissing(true);
						setAgentsLoaded(true);
					}
					return;
				}
				if (!response.ok) {
					if (!cancelled) {
						setAgentsReadError(`http_${response.status}`);
						setAgentsLoaded(true);
					}
					return;
				}
				const payload = (await response.json()) as {
					agents?: unknown;
				};
				if (!Array.isArray(payload.agents)) {
					throw new Error("invalid_response");
				}
				if (!cancelled) {
					// Inactive agents cannot reply, and the save route refuses them.
					setAgents(
						(payload.agents as readonly AiAgentSummary[]).filter(
							(agent) => agent.is_active !== false,
						),
					);
					setAgentsLoaded(true);
				}
			} catch (error) {
				if (!cancelled) {
					setAgentsReadError(
						error instanceof Error && error.message === "invalid_response"
							? "invalid_response"
							: "request_failed",
					);
					setAgentsLoaded(true);
				}
			}
		};
		void run();
		return () => {
			cancelled = true;
		};
	}, []);

	// The saved agent is called out as inactive or deleted only after a
	// successful list read. A failed read keeps it, and Save sends it back.
	const savedAgentUnavailable =
		agentsLoaded &&
		!agentsEndpointMissing &&
		agentsReadError === null &&
		agentId !== NO_AGENT_VALUE &&
		!agents.some((agent) => agent.id === agentId);
	const selectedAgent = savedAgentUnavailable ? NO_AGENT_VALUE : agentId;

	const handleSave = useCallback(async () => {
		setSaveState({ kind: "saving" });
		try {
			await saveChannelFields([
				{ field: "autoReplyMode", value: mode },
				{
					field: "autoReplyAgentId",
					value: selectedAgent === NO_AGENT_VALUE ? "" : selectedAgent,
				},
			]);
			setAgentId(selectedAgent);
			setSaveState({ kind: "saved" });
		} catch (error) {
			setSaveState({
				kind: "error",
				code: error instanceof Error ? error.message : "save_failed",
			});
		}
	}, [mode, saveChannelFields, selectedAgent]);

	const errorMessage = (code: string) => {
		if (code === "auto_reply_agent_not_found") return t("agentNotFound");
		if (code === "field_update_failed" || code.includes("invalid")) {
			return t("backendUnavailable");
		}
		return t("unableToSave", { errorCode: code });
	};

	const showNoAgentBanner =
		mode !== "off" &&
		selectedAgent === NO_AGENT_VALUE &&
		!agentsEndpointMissing &&
		agentsReadError === null &&
		!savedAgentUnavailable;
	const noAgentsAvailable =
		agentsLoaded && agentsReadError === null && agents.length === 0;

	return (
		<SettingsChannelSectionCard
			id={CHANNEL_SECTION_IDS.autoReply}
			step={step}
			title={t("title")}
			description={t("description")}
		>
			<div className="space-y-2">
				<label
					htmlFor="auto-reply-mode"
					className="text-sm font-medium leading-none"
				>
					{t("replyMode")}
				</label>
				<Select
					value={mode}
					onValueChange={(v) => setMode(v as SelectableAutoReplyMode)}
				>
					<SelectTrigger id="auto-reply-mode" className="w-full md:w-80">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{AUTO_REPLY_MODES.map((option) => (
							<SelectItem key={option.value} value={option.value}>
								<div className="flex flex-col items-start">
									<span className="font-medium">{t(option.labelKey)}</span>
									<span className="text-xs text-muted-foreground">
										{t(option.subtitleKey)}
									</span>
								</div>
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<p className="text-xs text-muted-foreground">
					{t(AUTO_REPLY_MODE_KEY_BY_VALUE[mode].subtitleKey)}
				</p>
			</div>

			{/* Agent selector: active agents only */}
			<div className="space-y-2">
				<label
					htmlFor="auto-reply-agent"
					className="text-sm font-medium leading-none"
				>
					{t("agent")}
				</label>
				{agentsReadError ? (
					// The list is unknown: the picker is locked and Save keeps the
					// agent that is already assigned.
					<div className="space-y-1.5">
						<Select disabled value={NO_AGENT_VALUE}>
							<SelectTrigger id="auto-reply-agent" className="w-full md:w-80">
								<SelectValue placeholder={t("selectAgent")} />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={NO_AGENT_VALUE}>
									{t("selectAgent")}
								</SelectItem>
							</SelectContent>
						</Select>
						<p className="text-xs text-destructive" role="alert">
							{t("agentsLoadFailed", { errorCode: agentsReadError })}
						</p>
					</div>
				) : agentsEndpointMissing || noAgentsAvailable ? (
					<div className="space-y-1.5">
						<Select disabled value={NO_AGENT_VALUE}>
							<SelectTrigger id="auto-reply-agent" className="w-full md:w-80">
								<SelectValue placeholder={t("noAgentsYet")} />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={NO_AGENT_VALUE}>
									{t("noAgentsYet")}
								</SelectItem>
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">
							{t("noAgentsConfiguredPrefix")}{" "}
							<a
								href="/settings/integrations/ai"
								className="underline text-foreground hover:text-primary"
							>
								{t("configureAiProvider")}
							</a>{" "}
							{t("noAgentsConfiguredSuffix")}
						</p>
					</div>
				) : (
					<Select
						value={selectedAgent}
						onValueChange={(value) => {
							setAgentId(value);
							setSaveState({ kind: "idle" });
						}}
					>
						<SelectTrigger id="auto-reply-agent" className="w-full md:w-80">
							<SelectValue placeholder={t("selectAgent")} />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={NO_AGENT_VALUE}>{t("noAgent")}</SelectItem>
							{agents.map((agent) => (
								<SelectItem key={agent.id} value={agent.id}>
									{agent.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}
				{savedAgentUnavailable ? (
					<p
						className="text-xs text-amber-700 dark:text-amber-400"
						role="status"
					>
						{t("savedAgentInactive")}
					</p>
				) : null}
			</div>

			{/* No-agent warning banner */}
			{showNoAgentBanner ? (
				<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
					<div className="flex items-start gap-2">
						<InfoIcon className="size-4 shrink-0 mt-0.5" />
						<div>
							<p className="font-medium">{t("noAgentSelectedTitle")}</p>
							<p className="text-xs mt-0.5">
								{t.rich("noAgentSelectedDescription", {
									mode: () => (
										<strong>
											{t(AUTO_REPLY_MODE_KEY_BY_VALUE[mode].labelKey)}
										</strong>
									),
								})}
							</p>
						</div>
					</div>
				</div>
			) : null}

			{/* Save button + status */}
			<div className="flex flex-col sm:flex-row sm:items-center gap-3">
				<Button
					type="button"
					onClick={() => void handleSave()}
					disabled={saveState.kind === "saving"}
					size="sm"
					className="w-full sm:w-auto"
				>
					{saveState.kind === "saving" ? (
						<>
							<Loader2Icon className="size-3.5 animate-spin" />
							{t("saving")}
						</>
					) : (
						t("save")
					)}
				</Button>
				{saveState.kind === "saved" ? (
					<span
						className="text-xs text-emerald-600 dark:text-emerald-400"
						role="status"
					>
						{t("saved")}
					</span>
				) : null}
				{saveState.kind === "error" ? (
					<span className="text-xs text-destructive" role="alert">
						{errorMessage(saveState.code)}
					</span>
				) : null}
			</div>
		</SettingsChannelSectionCard>
	);
};
