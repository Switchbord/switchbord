"use client";

/**
 * BORD-339: Per-tool artefact renderers.
 *
 * Each renderer returns an `ArtefactCard` child body (and chooses the
 * variant + title) for a single mutation tool. The `renderArtefact`
 * factory dispatches on tool name and falls back to a generic KV card.
 */

import { Badge } from "@repo/design-system/components/ui/badge";
import type { ReactNode } from "react";
import {
	ArtefactCard,
	type ArtefactVariant,
	KeyValueRows,
} from "../artefact-card";

// ---------------------------------------------------------------------------
// Small display helpers
// ---------------------------------------------------------------------------

function str(v: unknown): string | undefined {
	if (v === null || v === undefined) return undefined;
	if (typeof v === "string") return v.length > 0 ? v : undefined;
	return String(v);
}

function arr(v: unknown): string[] | undefined {
	if (!Array.isArray(v)) return undefined;
	return v.map((x) => String(x));
}

function Field({
	label,
	value,
	mono = false,
}: {
	label: string;
	value: ReactNode;
	mono?: boolean;
}) {
	return (
		<div className="grid grid-cols-[auto_1fr] gap-x-3 items-start">
			<dt className="text-xs font-medium text-muted-foreground">{label}</dt>
			<dd
				className={`text-xs text-foreground break-words whitespace-pre-wrap ${
					mono ? "font-mono" : ""
				}`}
			>
				{value}
			</dd>
		</div>
	);
}

function MessagePreview({ body }: { body: string }) {
	return (
		<div className="rounded-md border bg-background p-2 text-xs whitespace-pre-wrap">
			{body.length > 400 ? `${body.slice(0, 400)}…` : body}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Per-tool renderers
// ---------------------------------------------------------------------------

export interface ArtefactRenderArgs {
	toolName: string;
	input: Record<string, unknown>;
	footer?: ReactNode;
}

function UpsertContactCard({ input, footer }: ArtefactRenderArgs) {
	const phone = str(input.phone_e164);
	const name = str(input.name);
	const email = str(input.email);
	const locale = str(input.locale);
	return (
		<ArtefactCard
			title={name ? `Save contact · ${name}` : "Save contact"}
			toolName="upsertContact"
			input={input}
			variant="create"
			footer={footer}
		>
			<dl className="space-y-1.5">
				{phone ? <Field label="Phone" value={phone} mono /> : null}
				{name ? <Field label="Name" value={name} /> : null}
				{email ? <Field label="Email" value={email} /> : null}
				{locale ? <Field label="Locale" value={locale} /> : null}
			</dl>
		</ArtefactCard>
	);
}

function UpdateContactCard({ input, footer }: ArtefactRenderArgs) {
	const contactId = str(input.contactId);
	const name = str(input.name);
	const email = str(input.email);
	const phone = str(input.phone);
	const notes = str(input.notes);
	return (
		<ArtefactCard
			title={name ? `Update contact · ${name}` : "Update contact"}
			toolName="updateContact"
			input={input}
			variant="update"
			footer={footer}
		>
			<dl className="space-y-1.5">
				{contactId ? <Field label="Contact" value={contactId} mono /> : null}
				{name ? <Field label="Name →" value={name} /> : null}
				{email ? <Field label="Email →" value={email} /> : null}
				{phone ? <Field label="Phone →" value={phone} mono /> : null}
				{notes ? <Field label="Notes →" value={notes} /> : null}
			</dl>
		</ArtefactCard>
	);
}

function SendMessageCard({ input, footer }: ArtefactRenderArgs) {
	const conversationId = str(input.conversationId);
	const recipient = str(input.recipientPhone);
	const content = str(input.content) ?? "";
	return (
		<ArtefactCard
			title="Send message"
			toolName="sendMessage"
			input={input}
			variant="send"
			footer={footer}
		>
			<dl className="space-y-1.5">
				{recipient ? (
					<Field label="To" value={recipient} mono />
				) : conversationId ? (
					<Field label="Conversation" value={conversationId} mono />
				) : null}
				<div className="space-y-1">
					<p className="text-xs font-medium text-muted-foreground">Message</p>
					<MessagePreview body={content} />
				</div>
			</dl>
		</ArtefactCard>
	);
}

function SendTemplateMessageCard({ input, footer }: ArtefactRenderArgs) {
	const recipient = str(input.recipientPhone) ?? str(input.conversationId);
	const templateName = str(input.templateName) ?? str(input.templateId);
	const vars = input.variables as Record<string, unknown> | undefined;
	return (
		<ArtefactCard
			title="Send template message"
			toolName="sendTemplateMessage"
			input={input}
			variant="send"
			footer={footer}
		>
			<dl className="space-y-1.5">
				{recipient ? <Field label="To" value={recipient} mono /> : null}
				{templateName ? (
					<Field
						label="Template"
						value={<Badge variant="outline">{templateName}</Badge>}
					/>
				) : null}
				{vars && Object.keys(vars).length > 0 ? (
					<Field
						label="Variables"
						value={
							<pre className="text-[11px] font-mono whitespace-pre-wrap">
								{JSON.stringify(vars, null, 2)}
							</pre>
						}
					/>
				) : null}
			</dl>
		</ArtefactCard>
	);
}

function CreateCampaignCard({ input, footer }: ArtefactRenderArgs) {
	const name = str(input.name);
	const templateId = str(input.templateId);
	const templateText = str(input.templateText);
	const audience = str(input.audienceDescription);
	const scheduledAt = str(input.scheduledAt);
	return (
		<ArtefactCard
			title={name ? `New campaign · ${name}` : "New campaign"}
			toolName="createCampaign"
			input={input}
			variant="create"
			footer={footer}
		>
			<dl className="space-y-1.5">
				{audience ? <Field label="Audience" value={audience} /> : null}
				{templateId ? (
					<Field
						label="Template"
						value={<Badge variant="outline">{templateId}</Badge>}
					/>
				) : templateText ? (
					<div className="space-y-1">
						<p className="text-xs font-medium text-muted-foreground">Message</p>
						<MessagePreview body={templateText} />
					</div>
				) : null}
				{scheduledAt ? (
					<Field label="Scheduled" value={scheduledAt} />
				) : (
					<Field label="Scheduled" value="Draft (no send time)" />
				)}
			</dl>
		</ArtefactCard>
	);
}

function CreateJourneyCard({ input, footer }: ArtefactRenderArgs) {
	const name = str(input.name);
	const description = str(input.description);
	const steps = Array.isArray(input.steps) ? (input.steps as unknown[]) : [];
	return (
		<ArtefactCard
			title={name ? `New journey · ${name}` : "New journey"}
			toolName="createJourney"
			input={input}
			variant="create"
			footer={footer}
		>
			<dl className="space-y-1.5">
				{description ? <Field label="Trigger" value={description} /> : null}
				<Field
					label="Steps"
					value={`${steps.length} step${steps.length === 1 ? "" : "s"}`}
				/>
			</dl>
		</ArtefactCard>
	);
}

function CreateTemplateCard({ input, footer }: ArtefactRenderArgs) {
	const name = str(input.name);
	const category = str(input.category);
	const language = str(input.language) ?? "en";
	const body = str(input.bodyText) ?? "";
	return (
		<ArtefactCard
			title={name ? `New template · ${name}` : "New template"}
			toolName="createTemplate"
			input={input}
			variant="create"
			footer={footer}
		>
			<dl className="space-y-1.5">
				{category ? (
					<Field
						label="Category"
						value={<Badge variant="outline">{category}</Badge>}
					/>
				) : null}
				<Field label="Language" value={language} />
				<div className="space-y-1">
					<p className="text-xs font-medium text-muted-foreground">Body</p>
					<MessagePreview body={body} />
				</div>
			</dl>
		</ArtefactCard>
	);
}

function WriteWorkspaceMemoryCard({ input, footer }: ArtefactRenderArgs) {
	const title = str(input.title) ?? "Memory entry";
	const body = str(input.body) ?? "";
	const tags = arr(input.tags) ?? [];
	const snippet = body.length > 160 ? `${body.slice(0, 160)}…` : body;
	return (
		<ArtefactCard
			title={`Remember · ${title}`}
			toolName="writeWorkspaceMemory"
			input={input}
			variant="create"
			footer={footer}
		>
			<dl className="space-y-1.5">
				<Field label="Snippet" value={snippet} />
				{tags.length > 0 ? (
					<Field
						label="Tags"
						value={
							<span className="flex flex-wrap gap-1">
								{tags.map((t) => (
									<Badge key={t} variant="outline" className="text-[10px]">
										{t}
									</Badge>
								))}
							</span>
						}
					/>
				) : null}
			</dl>
		</ArtefactCard>
	);
}

// ---------------------------------------------------------------------------
// Generic variant + title inference for fallback
// ---------------------------------------------------------------------------

function inferVariant(toolName: string): ArtefactVariant {
	const lc = toolName.toLowerCase();
	if (lc.startsWith("delete") || lc.startsWith("remove")) return "delete";
	if (lc.startsWith("send")) return "send";
	if (
		lc.startsWith("update") ||
		lc.startsWith("edit") ||
		lc.startsWith("tag") ||
		lc.startsWith("add") ||
		lc.startsWith("record")
	) {
		return "update";
	}
	return "create";
}

function humaniseToolName(toolName: string): string {
	// "upsertContact" -> "Upsert Contact"
	return toolName
		.replace(/([A-Z])/g, " $1")
		.replace(/^./, (c) => c.toUpperCase())
		.trim();
}

export function FallbackArtefactCard({
	toolName,
	input,
	footer,
}: ArtefactRenderArgs) {
	return (
		<ArtefactCard
			title={humaniseToolName(toolName)}
			toolName={toolName}
			input={input}
			variant={inferVariant(toolName)}
			footer={footer}
		>
			<KeyValueRows input={input} />
		</ArtefactCard>
	);
}

// ---------------------------------------------------------------------------
// Public dispatcher
// ---------------------------------------------------------------------------

const RENDERERS: Record<string, (args: ArtefactRenderArgs) => ReactNode> = {
	upsertContact: UpsertContactCard,
	createContact: UpsertContactCard,
	updateContact: UpdateContactCard,
	sendMessage: SendMessageCard,
	sendTemplateMessage: SendTemplateMessageCard,
	createCampaign: CreateCampaignCard,
	createJourney: CreateJourneyCard,
	createTemplate: CreateTemplateCard,
	writeWorkspaceMemory: WriteWorkspaceMemoryCard,
};

export function renderArtefact(args: ArtefactRenderArgs): ReactNode {
	const renderer = RENDERERS[args.toolName] ?? FallbackArtefactCard;
	return renderer(args);
}
