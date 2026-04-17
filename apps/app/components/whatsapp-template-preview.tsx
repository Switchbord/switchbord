"use client";

import type React from "react";

interface Component {
	type: "HEADER" | "BODY" | "FOOTER" | "BUTTONS";
	format?: "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
	text?: string;
	buttons?: Array<{ type: string; text: string; url?: string }>;
}

interface Props {
	components: Component[];
	variableValues?: Record<string, string>;
}

function replaceVars(
	text: string,
	vars: Record<string, string>,
): React.ReactNode {
	const parts = text.split(/(\{\{\d+\}\})/g);
	return parts.map((part, i) => {
		const m = part.match(/\{\{(\d+)\}\}/);
		if (m) {
			const val = vars[m[1]];
			return val ? (
				// biome-ignore lint/suspicious/noArrayIndexKey: text parts are positional and stable per render
				<span key={i} className="text-foreground">
					{val}
				</span>
			) : (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: text parts are positional and stable per render
					key={i}
					className="rounded bg-amber-100 px-1 text-amber-700 font-mono text-xs"
				>
					{part}
				</span>
			);
		}
		return part;
	});
}

export function WhatsAppTemplatePreview({
	components,
	variableValues = {},
}: Props) {
	const header = components.find((c) => c.type === "HEADER");
	const body = components.find((c) => c.type === "BODY");
	const footer = components.find((c) => c.type === "FOOTER");
	const buttonsComp = components.find((c) => c.type === "BUTTONS");

	if (components.length === 0) {
		return (
			<div className="flex items-center justify-center h-40 rounded-lg border border-dashed">
				<p className="text-sm text-muted-foreground">No template to preview</p>
			</div>
		);
	}

	return (
		<div className="mx-auto max-w-xs">
			{/* Phone chrome */}
			<div className="rounded-3xl border-4 border-zinc-800 bg-zinc-800 shadow-xl overflow-hidden">
				{/* WhatsApp header bar */}
				<div className="bg-[#075E54] px-3 py-2 flex items-center gap-2">
					<div className="size-8 rounded-full bg-zinc-300" />
					<div>
						<p className="text-white text-xs font-semibold">Contact</p>
						<p className="text-green-200 text-xs">online</p>
					</div>
				</div>
				{/* Chat area */}
				<div className="bg-[#ECE5DD] min-h-48 p-3">
					<div className="ml-auto max-w-[85%]">
						{/* Message bubble */}
						<div className="rounded-lg rounded-tr-none bg-white shadow-sm overflow-hidden">
							{/* Header */}
							{header?.format === "IMAGE" && (
								<div className="h-32 bg-zinc-200 flex items-center justify-center">
									<span className="text-zinc-400 text-xs">IMAGE</span>
								</div>
							)}
							{header?.format === "TEXT" && header.text && (
								<div className="px-3 pt-2 font-semibold text-sm">
									{replaceVars(header.text, variableValues)}
								</div>
							)}
							{header?.format === "VIDEO" && (
								<div className="h-32 bg-zinc-700 flex items-center justify-center">
									<span className="text-white text-xs">&#9654; VIDEO</span>
								</div>
							)}
							{header?.format === "DOCUMENT" && (
								<div className="px-3 py-2 flex items-center gap-2 border-b">
									<span className="text-2xl">📄</span>
									<span className="text-xs text-zinc-500">Document</span>
								</div>
							)}
							{/* Body */}
							{body?.text && (
								<div className="px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap">
									{replaceVars(body.text, variableValues)}
								</div>
							)}
							{/* Footer */}
							{footer?.text && (
								<div className="px-3 pb-2 text-xs text-zinc-400">
									{footer.text}
								</div>
							)}
							{/* Timestamp */}
							<div className="px-3 pb-1 text-right">
								<span className="text-xs text-zinc-400">9:41 ✓✓</span>
							</div>
						</div>
						{/* Buttons */}
						{buttonsComp?.buttons && buttonsComp.buttons.length > 0 && (
							<div className="mt-0.5 space-y-0.5">
								{buttonsComp.buttons.map((btn, i) => (
									<div
										// biome-ignore lint/suspicious/noArrayIndexKey: button list is short and stable per template
										key={i}
										className="rounded-lg bg-white shadow-sm px-3 py-2 text-center"
									>
										<span className="text-[#00A884] text-sm font-medium">
											{btn.type === "URL"
												? "↗ "
												: btn.type === "PHONE_NUMBER"
													? "📞 "
													: ""}
											{btn.text}
										</span>
									</div>
								))}
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
