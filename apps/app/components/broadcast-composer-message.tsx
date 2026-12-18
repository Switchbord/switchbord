import { Badge } from "@repo/design-system/components/ui/badge";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import type { CampaignTemplateVariable, Template } from "@repo/domain";
import { ExternalLinkIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Choice } from "./broadcast-composer-field";
import {
	inspectTemplate,
	isStopButton,
	type MessageInputs,
	type MessageLayout,
	type ReplyId,
	replyLabels,
	type Sender,
	sourceLabels,
} from "./broadcast-composer-model";
import { TemplateHeaderMediaAssetPicker } from "./template-header-media-asset-picker";
import { WhatsAppTemplatePreview } from "./whatsapp-template-preview";

export function StudioLink() {
	return (
		<a
			className="inline-flex items-center gap-1 font-medium text-sm underline underline-offset-4"
			href="/templates/studio"
			rel="noopener noreferrer"
			target="_blank"
		>
			Template Studio <ExternalLinkIcon className="size-3.5" />
			<span className="sr-only"> (opens in a new tab)</span>
		</a>
	);
}

export function TemplateSelector({
	sender,
	selected,
	onSelect,
}: {
	sender: Sender;
	selected?: Template;
	onSelect: (id: string) => void;
}) {
	const group = useId();
	const [query, setQuery] = useState("");
	const [locale, setLocale] = useState("");
	const { choices, counts } = useMemo(() => {
		const counts = new Map<string, number>();
		const choices = sender.templates.map((template) => {
			const layout = inspectTemplate(template);
			const title = `${template.name} · ${template.locale}`;
			counts.set(title, (counts.get(title) ?? 0) + 1);
			return { template, layout, title };
		});
		return { choices, counts };
	}, [sender.templates]);
	const matches = (search: string, language: string) =>
		choices.filter(
			({ template, layout }) =>
				(!language || template.locale === language) &&
				[
					template.name,
					template.prettyName,
					template.id,
					typeof layout === "string" ? "" : layout.body,
				]
					.join(" ")
					.toLowerCase()
					.includes(search.trim().toLowerCase()),
		);
	const filtered = matches(query, locale);
	const filter = (search: string, language: string) => {
		setQuery(search);
		setLocale(language);
		if (
			selected &&
			!matches(search, language).some(
				({ template }) => template.id === selected.id,
			)
		)
			onSelect("");
	};
	return (
		<div className="grid min-w-0 content-start gap-3">
			<div className="grid min-w-0 gap-2 @2xl:grid-cols-[minmax(0,1fr)_10rem]">
				<Label className="grid min-w-0 gap-1.5 font-medium text-sm">
					Search templates
					<Input
						type="search"
						value={query}
						onChange={(e) => filter(e.target.value, locale)}
						placeholder="Name, ID or message text"
					/>
				</Label>
				<Choice
					label="Template language"
					value={locale}
					onChange={(e) => filter(query, e.target.value)}
				>
					<option value="">All languages</option>
					{[...new Set(sender.templates.map((t) => t.locale))]
						.sort()
						.map((code) => (
							<option key={code} value={code}>
								{code}
							</option>
						))}
				</Choice>
			</div>
			<p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
				{filtered.length} approved for {sender.label}
			</p>
			<fieldset className="max-h-64 min-w-0 divide-y overflow-y-auto rounded-lg border">
				<legend className="sr-only">Approved templates</legend>
				{filtered.map(({ template, title, layout }) => {
					const label =
						(counts.get(title) ?? 0) > 1 ? `${title} · ${template.id}` : title;
					return (
						<Label
							key={template.id}
							className="flex min-w-0 cursor-pointer items-start gap-2.5 px-3 py-2.5 text-sm focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring hover:bg-muted/50 has-checked:bg-accent"
						>
							<input
								className="mt-1 shrink-0 accent-primary"
								type="radio"
								name={group}
								aria-label={label}
								value={template.id}
								checked={selected?.id === template.id}
								onChange={() => onSelect(template.id)}
							/>
							<span className="grid min-w-0 flex-1 gap-1">
								<span className="font-medium [overflow-wrap:anywhere]">
									{label}
								</span>
								<span className="truncate text-muted-foreground text-xs">
									{typeof layout === "string"
										? "Not supported in campaigns"
										: layout.body}
								</span>
							</span>
							<Badge
								variant="outline"
								className="hidden capitalize @3xl:inline-flex"
							>
								{template.category}
							</Badge>
						</Label>
					);
				})}
				{!filtered.length && (
					<p className="p-4 text-muted-foreground text-sm">
						No matches. Try another language or search term.
					</p>
				)}
			</fieldset>
			<div className="text-muted-foreground text-sm">
				Need a new template? Open <StudioLink />, then refresh the catalog after
				approval.
			</div>
		</div>
	);
}

export function MessageFields({
	layout,
	inputs,
	onChange,
}: {
	layout: MessageLayout;
	inputs: MessageInputs;
	onChange: (next: MessageInputs) => void;
}) {
	const quickReplies = layout.buttons.filter(
		(button) => button.type === "QUICK_REPLY",
	);
	return (
		<>
			{layout.image && (
				<TemplateHeaderMediaAssetPicker
					value={inputs.imageUrl}
					onChange={(imageUrl) => onChange({ ...inputs, imageUrl })}
				/>
			)}
			{layout.positions.length > 0 && (
				<fieldset className="grid min-w-0 gap-2">
					<legend className="mb-1 font-medium text-sm">
						Message variables
					</legend>
					<p className="text-muted-foreground text-xs">
						Fixed text is the same for everyone. A fallback is used only when a
						contact’s name is missing. Leave it blank for no fallback.
					</p>
					{layout.positions.map((position) => {
						const token = `{{${position}}}`;
						const binding = inputs.bindings[position];
						const literal = binding?.source === "literal";
						return (
							<div key={token} className="grid min-w-0 gap-2 @2xl:grid-cols-2">
								<Choice
									label={`Source for ${token}`}
									value={binding?.source ?? ""}
									onChange={(e) => {
										const bindings = { ...inputs.bindings };
										const source = e.target
											.value as CampaignTemplateVariable["source"];
										if (source) bindings[position] = { source, text: "" };
										else delete bindings[position];
										onChange({ ...inputs, bindings });
									}}
								>
									<option value="">Choose a source</option>
									{Object.entries(sourceLabels).map(([source, label]) => (
										<option key={source} value={source}>
											{label}
										</option>
									))}
								</Choice>
								{binding && (
									<Label className="grid min-w-0 gap-1.5 font-medium text-sm">
										{literal
											? `Text for ${token}`
											: `Fallback for ${token} (optional)`}
										<Input
											value={binding.text}
											maxLength={1024}
											onChange={(e) =>
												onChange({
													...inputs,
													bindings: {
														...inputs.bindings,
														[position]: { ...binding, text: e.target.value },
													},
												})
											}
										/>
									</Label>
								)}
							</div>
						);
					})}
				</fieldset>
			)}
			{quickReplies.length > 0 && (
				<fieldset className="grid min-w-0 gap-2">
					<legend className="mb-1 font-medium text-sm">Quick replies</legend>
					<p className="text-muted-foreground text-xs">
						Choose a distinct route for each first reply. Always map requests to
						stop messages to the marketing opt-out. No automatic reply is sent.
					</p>
					{quickReplies.map(({ index, text }) => (
						<Choice
							key={index}
							label={`Reply to ${text}`}
							value={inputs.replies[index] ?? ""}
							onChange={(e) =>
								onChange({
									...inputs,
									replies: {
										...inputs.replies,
										[index]: e.target.value as ReplyId,
									},
								})
							}
						>
							<option value="">Choose a route</option>
							{Object.entries(replyLabels)
								.filter(
									([id]) => isStopButton(text) === (id === "marketing_opt_out"),
								)
								.map(([id, label]) => (
									<option key={id} value={id}>
										{label}
									</option>
								))}
						</Choice>
					))}
				</fieldset>
			)}
			{!layout.image && !layout.positions.length && !quickReplies.length && (
				<p className="text-muted-foreground text-sm">
					The approved message is ready as written. No variables, images or
					quick replies to set up.
				</p>
			)}
		</>
	);
}

export function MessagePreview({
	layout,
	inputs,
	template,
}: {
	layout: MessageLayout;
	inputs: MessageInputs;
	template: Template;
}) {
	const samples: Record<string, string> = {};
	for (const position of layout.positions) {
		const binding = inputs.bindings[position];
		if (binding)
			samples[position] =
				binding.source === "literal"
					? binding.text.trim()
					: `[${sourceLabels[binding.source]}]`;
	}
	return (
		<aside
			className="grid min-w-0 content-start gap-2 rounded-lg bg-muted/50 p-4 @2xl:sticky @2xl:top-2"
			aria-label="Message layout"
		>
			<div className="flex flex-wrap items-center justify-between gap-1 text-sm">
				<span className="font-medium">Live preview</span>
				<Badge variant="outline">{template.locale}</Badge>
			</div>
			<p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
				{template.name}
			</p>
			<div className="min-w-0 pl-1 [overflow-wrap:anywhere]">
				<WhatsAppTemplatePreview
					frame="bubble-only"
					timestamp="Preview"
					sampleValues={samples}
					components={[
						// Never display an approval handle or remote sample URL as the selected image.
						...(layout.image
							? [
									{
										type: "HEADER",
										format: "IMAGE",
										example: inputs.imageUrl
											? { header_url: [inputs.imageUrl] }
											: undefined,
									},
								]
							: []),
						...(layout.header
							? [{ type: "HEADER", format: "TEXT", text: layout.header }]
							: []),
						{ type: "BODY", text: layout.body },
						...(layout.footer ? [{ type: "FOOTER", text: layout.footer }] : []),
						{ type: "BUTTONS", buttons: layout.buttons },
					]}
				/>
			</div>
			{layout.buttons.map(
				(button) =>
					button.destination && (
						<p
							key={button.index}
							className="text-muted-foreground text-xs [overflow-wrap:anywhere]"
						>
							{button.text}: {button.destination}
						</p>
					),
			)}
			<p className="text-muted-foreground text-xs leading-relaxed">
				Layout only.{" "}
				{layout.positions.length > 0 && "Names in brackets vary by contact. "}
				Check actual samples after saving.
			</p>
		</aside>
	);
}
