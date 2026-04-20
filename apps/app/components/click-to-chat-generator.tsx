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
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	CheckIcon,
	CopyIcon,
	ExternalLinkIcon,
	MessageSquareIcon,
} from "lucide-react";
import { useCallback, useState } from "react";

interface ClickToChatGeneratorProps {
	/** Phone number in international format (digits only, or with leading +). When provided the field is read-only. */
	readonly phoneNumber?: string;
}

/**
 * Builds a wa.me click-to-chat link from a phone number and optional message.
 * Phone numbers should be in international format without + or spaces.
 */
const buildWaLink = (phone: string, message?: string): string => {
	const normalized = phone.replace(/[^0-9]/g, "");
	let link = `https://wa.me/${normalized}`;
	if (message) {
		link += `?text=${encodeURIComponent(message)}`;
	}
	return link;
};

export const ClickToChatGenerator = ({
	phoneNumber: phoneNumberProp,
}: ClickToChatGeneratorProps) => {
	const [customPhone, setCustomPhone] = useState("");
	const [preFilledMessage, setPreFilledMessage] = useState("");
	const [copied, setCopied] = useState(false);

	const hasProvidedPhone = Boolean(phoneNumberProp);
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
	const activePhone = hasProvidedPhone ? phoneNumberProp! : customPhone;

	const displayPhone = activePhone.startsWith("+")
		? activePhone
		: activePhone
			? `+${activePhone}`
			: "";
	const waLink = buildWaLink(activePhone, preFilledMessage || undefined);

	const handleCopy = useCallback(async () => {
		try {
			await navigator.clipboard.writeText(waLink);
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		} catch {
			// Clipboard API not available — silent fallback
		}
	}, [waLink]);

	const handleOpen = useCallback(() => {
		window.open(waLink, "_blank", "noopener,noreferrer");
	}, [waLink]);

	return (
		<Card className="border-border/70">
			<CardHeader>
				<CardTitle>Click-to-Chat Link Generator</CardTitle>
				<CardDescription>
					Create a direct WhatsApp link with an optional pre-filled message
					{hasProvidedPhone ? ` for ${displayPhone}` : ""}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{/* Phone number */}
				<div className="space-y-2">
					<Label htmlFor="ctc-phone-number">Phone number</Label>
					{hasProvidedPhone ? (
						<Input
							id="ctc-phone-number"
							readOnly
							value={displayPhone}
							className="bg-muted/50"
						/>
					) : (
						<Input
							id="ctc-phone-number"
							placeholder="e.g. 15551234567"
							value={customPhone}
							onChange={(e) => setCustomPhone(e.target.value)}
						/>
					)}
				</div>

				{/* Pre-filled message */}
				<div className="space-y-2">
					<Label htmlFor="ctc-prefilled-message">
						Pre-filled message{" "}
						<span className="font-normal text-muted-foreground">
							(optional)
						</span>
					</Label>
					<Textarea
						id="ctc-prefilled-message"
						placeholder="Hi, I'd like to know more about…"
						value={preFilledMessage}
						onChange={(e) => setPreFilledMessage(e.target.value)}
						rows={3}
						className="resize-none"
					/>
				</div>

				{/* Generated link (read-only) */}
				<div className="space-y-2">
					<Label htmlFor="ctc-generated-link">Generated link</Label>
					<Input
						id="ctc-generated-link"
						readOnly
						value={activePhone ? waLink : ""}
						placeholder={
							activePhone ? "" : "Enter a phone number to generate a link"
						}
						className="bg-muted/50 font-mono text-sm"
					/>
				</div>

				{/* Action buttons */}
				<div className="flex flex-wrap items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						onClick={handleCopy}
						disabled={!activePhone}
						className="gap-1.5"
					>
						{copied ? (
							<CheckIcon className="size-3.5" />
						) : (
							<CopyIcon className="size-3.5" />
						)}
						{copied ? "Copied" : "Copy Link"}
					</Button>
					<Button
						variant="outline"
						size="sm"
						onClick={handleOpen}
						disabled={!activePhone}
						className="gap-1.5"
					>
						<ExternalLinkIcon className="size-3.5" />
						Open in WhatsApp
					</Button>
				</div>

				{/* Live preview */}
				<div className="space-y-2">
					<Label className="text-muted-foreground">Live preview</Label>
					<div className="rounded-lg border border-border/70 bg-muted/30 p-4">
						<div className="flex items-start gap-3">
							<div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-600/20 text-emerald-600 dark:bg-emerald-400/20 dark:text-emerald-400">
								<MessageSquareIcon className="size-4" />
							</div>
							<div className="min-w-0 space-y-1">
								{activePhone ? (
									<>
										<p className="text-sm font-medium truncate">
											{displayPhone}
										</p>
										{preFilledMessage ? (
											<p className="text-sm text-muted-foreground break-words whitespace-pre-wrap">
												{preFilledMessage}
											</p>
										) : (
											<p className="text-xs italic text-muted-foreground">
												No pre-filled message — user starts typing
											</p>
										)}
									</>
								) : (
									<p className="text-xs italic text-muted-foreground">
										Enter a phone number to see preview
									</p>
								)}
							</div>
						</div>
						{activePhone && (
							<div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
								<ExternalLinkIcon className="size-3" />
								<span className="truncate">{waLink}</span>
							</div>
						)}
					</div>
				</div>
			</CardContent>
		</Card>
	);
};
