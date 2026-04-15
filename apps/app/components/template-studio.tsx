"use client";
import dynamic from "next/dynamic";
import { useState, useCallback } from "react";
import { WhatsAppTemplatePreview } from "./whatsapp-template-preview";
import { AssetLibrary } from "./asset-library";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";

// Lazy load Monaco to avoid SSR issues
const MonacoEditor = dynamic(() => import("@monaco-editor/react"), {
	ssr: false,
});

const DEFAULT_TEMPLATE = JSON.stringify(
	{
		name: "my_template",
		category: "MARKETING",
		language: "en_US",
		components: [
			{ type: "HEADER", format: "TEXT", text: "Hello {{1}}!" },
			{
				type: "BODY",
				text: "Your order {{2}} is ready for pickup.\n\nThank you for choosing us!",
			},
			{ type: "FOOTER", text: "Reply STOP to unsubscribe" },
			{
				type: "BUTTONS",
				buttons: [
					{ type: "QUICK_REPLY", text: "Track Order" },
					{ type: "QUICK_REPLY", text: "Get Help" },
				],
			},
		],
	},
	null,
	2,
);

export function TemplateStudio() {
	const [json, setJson] = useState(DEFAULT_TEMPLATE);
	const [parseError, setParseError] = useState<string | null>(null);
	const [variables, setVariables] = useState<Record<string, string>>({});

	const handleJsonChange = useCallback((value: string | undefined) => {
		const v = value ?? "";
		setJson(v);
		try {
			JSON.parse(v);
			setParseError(null);
		} catch (e) {
			setParseError((e as Error).message);
		}
	}, []);

	let parsedComponents: unknown[] = [];
	try {
		const parsed = JSON.parse(json) as {
			components?: unknown[];
		} & unknown[];
		parsedComponents =
			(parsed as { components?: unknown[] }).components ??
			(Array.isArray(parsed) ? parsed : []);
	} catch {
		// ignore parse errors — preview shows empty state
	}

	// Detect variables in JSON
	const varMatches = [...json.matchAll(/\{\{(\d+)\}\}/g)];
	const varNums = [...new Set(varMatches.map((m) => m[1]))].sort();

	return (
		<div className="flex h-full gap-0 overflow-hidden">
			{/* Pane 1: JSON Editor */}
			<div className="flex flex-col w-1/3 border-r">
				<div className="flex items-center justify-between px-4 py-2 border-b bg-muted/30">
					<span className="text-sm font-medium">JSON Editor</span>
					{parseError && (
						<span className="text-xs text-destructive">Invalid JSON</span>
					)}
				</div>
				<div className="flex-1">
					<MonacoEditor
						height="100%"
						defaultLanguage="json"
						value={json}
						onChange={handleJsonChange}
						theme="vs"
						options={{
							minimap: { enabled: false },
							fontSize: 13,
							lineNumbers: "on",
							scrollBeyondLastLine: false,
							wordWrap: "on",
							formatOnPaste: true,
						}}
					/>
				</div>
			</div>

			{/* Pane 2: WhatsApp Preview */}
			<div className="flex flex-col w-1/3 border-r">
				<div className="px-4 py-2 border-b bg-muted/30">
					<span className="text-sm font-medium">Preview</span>
				</div>
				<div className="flex-1 overflow-auto p-4">
					<WhatsAppTemplatePreview
						components={
							parsedComponents as Array<{
								type: "HEADER" | "BODY" | "FOOTER" | "BUTTONS";
								format?: "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
								text?: string;
								buttons?: Array<{ type: string; text: string; url?: string }>;
							}>
						}
						variableValues={variables}
					/>
				</div>
				{varNums.length > 0 && (
					<div className="border-t p-3 space-y-2">
						<p className="text-xs text-muted-foreground font-medium">
							Variable values
						</p>
						{varNums.map((n) => (
							<div key={n} className="flex items-center gap-2">
								<span className="text-xs text-amber-600 font-mono w-12">{`{{${n}}}`}</span>
								<input
									className="flex-1 text-xs border rounded px-2 py-1"
									placeholder={`Variable ${n}`}
									value={variables[n] ?? ""}
									onChange={(e) =>
										setVariables((v) => ({ ...v, [n]: e.target.value }))
									}
								/>
							</div>
						))}
					</div>
				)}
			</div>

			{/* Pane 3: Assets + Margaret AI */}
			<div className="flex flex-col w-1/3">
				<Tabs defaultValue="assets" className="flex flex-col h-full">
					<div className="px-4 py-1 border-b bg-muted/30">
						<TabsList className="h-8">
							<TabsTrigger value="assets" className="text-xs px-3">
								Assets
							</TabsTrigger>
							<TabsTrigger value="margaret" className="text-xs px-3">
								Margaret AI
							</TabsTrigger>
						</TabsList>
					</div>
					<TabsContent value="assets" className="flex-1 overflow-auto p-3 mt-0">
						<AssetLibrary
							compact
							onSelect={(asset) => {
								// Copy asset URL to clipboard for pasting into the JSON editor
								navigator.clipboard
									.writeText(asset.public_url)
									.catch(() => null);
							}}
						/>
					</TabsContent>
					<TabsContent
						value="margaret"
						className="flex-1 flex items-center justify-center p-8 text-center mt-0"
					>
						<div className="space-y-2">
							<p className="text-sm font-medium">AI Template Composer</p>
							<p className="text-xs text-muted-foreground">
								Describe what you want and Margaret will generate the template
								JSON.
							</p>
							<p className="text-xs text-muted-foreground">
								Coming soon — Margaret integration in progress.
							</p>
						</div>
					</TabsContent>
				</Tabs>
			</div>
		</div>
	);
}
