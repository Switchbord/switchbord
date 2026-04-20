"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { useCallback, useState } from "react";

interface QrCodeCardProps {
	readonly phoneNumber: string;
	readonly preFilledMessage?: string;
	readonly size?: number;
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

export const QrCodeCard = ({
	phoneNumber,
	preFilledMessage,
	size = 256,
}: QrCodeCardProps) => {
	const [copied, setCopied] = useState(false);
	const [imageError, setImageError] = useState(false);

	const waLink = buildWaLink(phoneNumber, preFilledMessage);
	const normalizedPhone = phoneNumber.replace(/[^0-9]/g, "");

	// Build the QR code API URL
	const qrApiUrl = `/api/qrcode?phone=${encodeURIComponent(normalizedPhone)}&size=${size}`;
	const qrUrlWithMessage = preFilledMessage
		? `${qrApiUrl}&message=${encodeURIComponent(preFilledMessage)}`
		: qrApiUrl;

	const handleCopy = useCallback(async () => {
		try {
			await navigator.clipboard.writeText(waLink);
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		} catch {
			// Clipboard API not available — silent fallback
		}
	}, [waLink]);

	const handleDownload = useCallback(() => {
		const link = document.createElement("a");
		link.href = qrUrlWithMessage;
		link.download = `qr-whatsapp-${normalizedPhone}.png`;
		link.click();
	}, [qrUrlWithMessage, normalizedPhone]);

	const displayPhone = phoneNumber.startsWith("+")
		? phoneNumber
		: `+${phoneNumber}`;

	return (
		<Card className="border-border/70">
			<CardHeader>
				<CardTitle>Click-to-Chat QR Code</CardTitle>
				<CardDescription>
					Scan to start a WhatsApp conversation with {displayPhone}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{/* QR code image */}
				<div className="flex justify-center">
					{imageError ? (
						<div className="flex items-center justify-center rounded-lg border border-border/70 bg-muted/50 text-sm text-muted-foreground max-w-[200px] sm:max-w-none aspect-square w-full sm:w-auto">
							Failed to load QR code
						</div>
					) : (
						// eslint-disable-next-line @next/next/no-img-element
						// biome-ignore lint/performance/noImgElement: intentional <img> usage
						<img
							src={qrUrlWithMessage}
							alt={`QR code for WhatsApp ${displayPhone}`}
							className="rounded-lg border border-border/70 max-w-full h-auto"
							width={size}
							height={size}
							onError={() => setImageError(true)}
						/>
					)}
				</div>

				{/* wa.me link */}
				<div className="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-2">
					<a
						href={waLink}
						target="_blank"
						rel="noopener noreferrer"
						className="truncate text-sm font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
					>
						{waLink}
					</a>
				</div>

				{/* Action buttons */}
				<div className="flex flex-wrap items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						onClick={handleCopy}
						className="gap-1.5"
					>
						{copied ? (
							<CheckIcon className="size-3.5" />
						) : (
							<CopyIcon className="size-3.5" />
						)}
						{copied ? "Copied" : "Copy link"}
					</Button>
					<Button
						variant="outline"
						size="sm"
						onClick={handleDownload}
						className="gap-1.5"
					>
						<DownloadIcon className="size-3.5" />
						Download QR
					</Button>
				</div>
			</CardContent>
		</Card>
	);
};
