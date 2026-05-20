import { Button } from "@repo/design-system/components/ui/button";
import type { Message } from "@repo/domain";
import { SparklesIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";

export const getLatestInboundMessageId = (
	messages: readonly Message[],
): string | null => {
	let latest: Message | null = null;
	let latestTime = Number.NEGATIVE_INFINITY;
	for (const message of messages) {
		if (message.direction !== "inbound") continue;
		const timestamp = new Date(message.createdAt).getTime();
		const normalizedTime = Number.isNaN(timestamp) ? 0 : timestamp;
		if (!latest || normalizedTime >= latestTime) {
			latest = message;
			latestTime = normalizedTime;
		}
	}
	return latest?.id ?? null;
};

type RequestStatus =
	| "idle"
	| "queueing"
	| "queued"
	| "already_queued"
	| "error";

export const GbAgentDraftRunAction = ({
	conversationId,
	messages,
	pendingDraftCount = 0,
	onQueued,
}: {
	readonly conversationId: string;
	readonly messages: readonly Message[];
	readonly pendingDraftCount?: number;
	readonly onQueued?: (jobId: string | null) => void;
}) => {
	const t = useTranslations("inbox.workspace.drafts");
	const [status, setStatus] = useState<RequestStatus>("idle");
	const [accessAllowed, setAccessAllowed] = useState<boolean | null>(null);
	const latestInboundMessageId = useMemo(
		() => getLatestInboundMessageId(messages),
		[messages],
	);
	useEffect(() => {
		let cancelled = false;
		setAccessAllowed(null);
		void fetch("/api/inbox/gb-agent/access")
			.then(async (response) => {
				if (!response.ok) return false;
				const body = (await response.json().catch(() => ({}))) as {
					readonly modes?: {
						readonly draft_reply?: { readonly allowed?: boolean };
					};
				};
				return body.modes?.draft_reply?.allowed === true;
			})
			.then((allowed) => {
				if (!cancelled) setAccessAllowed(allowed);
			})
			.catch(() => {
				if (!cancelled) setAccessAllowed(false);
			});
		return () => {
			cancelled = true;
		};
	}, [conversationId]);

	useEffect(() => {
		setStatus("idle");
	}, [conversationId, latestInboundMessageId, pendingDraftCount]);

	if (accessAllowed !== true) return null;

	const disabled =
		status === "queueing" ||
		status === "queued" ||
		status === "already_queued" ||
		!latestInboundMessageId ||
		pendingDraftCount > 0;
	const label =
		pendingDraftCount > 0
			? t("gbAgentDraftPending")
			: latestInboundMessageId
				? status === "queueing"
					? t("gbAgentDraftQueueing")
					: t("gbAgentDraftAction")
				: t("gbAgentDraftNoInbound");

	const requestDraft = async () => {
		if (!latestInboundMessageId || disabled) return;
		setStatus("queueing");
		try {
			const response = await fetch(
				`/api/inbox/conversations/${encodeURIComponent(conversationId)}/connector-drafts/gb-agent`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						inboundMessageId: latestInboundMessageId,
						mode: "draft_reply",
					}),
				},
			);
			const body = (await response.json().catch(() => ({}))) as {
				readonly error?: string;
				readonly jobId?: string;
			};
			if (response.ok) {
				setStatus("queued");
				onQueued?.(body.jobId ?? null);
				return;
			}
			if (
				response.status === 409 &&
				body.error === "connector_draft_run_already_queued"
			) {
				setStatus("already_queued");
				onQueued?.(null);
				return;
			}
			setStatus("error");
		} catch {
			setStatus("error");
		}
	};

	return (
		<div className="flex items-center gap-2">
			<Button
				aria-label={label}
				className="gap-1.5"
				disabled={disabled}
				onClick={() => void requestDraft()}
				size="sm"
				type="button"
				variant="outline"
			>
				<SparklesIcon className="size-3.5" />
				{label}
			</Button>
			{status === "queued" ? (
				<span className="text-xs text-muted-foreground">
					{t("gbAgentDraftQueued")}
				</span>
			) : null}
			{status === "already_queued" ? (
				<span className="text-xs text-muted-foreground">
					{t("gbAgentDraftAlreadyQueued")}
				</span>
			) : null}
			{status === "error" ? (
				<span className="text-xs text-destructive">
					{t("gbAgentDraftQueueFailed")}
				</span>
			) : null}
		</div>
	);
};
