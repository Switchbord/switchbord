"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import { LifeBuoy, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { version as appVersion } from "../../../package.json";

type SupportType = "bug" | "feature_request" | "question";

interface SupportDialogProps {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly workspaceSlug: string;
	readonly buildVersion?: string;
}

export function SupportDialog({
	open,
	onOpenChange,
	workspaceSlug,
	buildVersion,
}: SupportDialogProps) {
	const [subject, setSubject] = useState("");
	const [message, setMessage] = useState("");
	const [type, setType] = useState<SupportType>("question");
	const [sendCopyToRequester, setSendCopyToRequester] = useState(false);
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [isSuccess, setIsSuccess] = useState(false);
	const [isSuccessFading, setIsSuccessFading] = useState(false);
	const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const fadeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const t = useTranslations();

	const clearPendingTimeouts = () => {
		if (fadeTimeoutRef.current) {
			clearTimeout(fadeTimeoutRef.current);
			fadeTimeoutRef.current = null;
		}
		if (closeTimeoutRef.current) {
			clearTimeout(closeTimeoutRef.current);
			closeTimeoutRef.current = null;
		}
	};

	const resetForm = () => {
		clearPendingTimeouts();
		setSubject("");
		setMessage("");
		setType("question");
		setSendCopyToRequester(false);
		setIsSubmitting(false);
		setIsSuccess(false);
		setIsSuccessFading(false);
	};

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen) {
			resetForm();
		}
		onOpenChange(nextOpen);
	};

	useEffect(() => {
		if (!open) {
			clearPendingTimeouts();
		}
		return () => {
			clearPendingTimeouts();
		};
	}, [open]);

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!subject.trim() || !message.trim()) return;

		setIsSubmitting(true);
		try {
			const response = await fetch("/api/support", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					subject: subject.trim(),
					message: message.trim(),
					type,
					workspaceSlug,
					sendCopyToRequester,
					clientContext: {
						currentPath:
							typeof window !== "undefined"
								? window.location.pathname
								: undefined,
						currentHash:
							typeof window !== "undefined" ? window.location.hash : undefined,
						pageTitle:
							typeof document !== "undefined" ? document.title : undefined,
						appVersion,
						buildVersion,
						locale:
							typeof navigator !== "undefined" ? navigator.language : undefined,
						timezone:
							typeof Intl !== "undefined"
								? Intl.DateTimeFormat().resolvedOptions().timeZone
								: undefined,
						viewport:
							typeof window !== "undefined"
								? `${window.innerWidth}x${window.innerHeight}`
								: undefined,
						submittedAt: new Date().toISOString(),
						userAgent:
							typeof navigator !== "undefined"
								? navigator.userAgent
								: undefined,
					},
				}),
			});

			if (!response.ok) {
				throw new Error("Failed to submit support request");
			}

			clearPendingTimeouts();
			setIsSuccess(true);
			setIsSuccessFading(false);
			fadeTimeoutRef.current = setTimeout(() => {
				setIsSuccessFading(true);
			}, 0);
			closeTimeoutRef.current = setTimeout(() => {
				handleOpenChange(false);
			}, 1000);
		} catch (error) {
			console.error("[support-dialog] Failed to submit:", error);
		} finally {
			setIsSubmitting(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<LifeBuoy className="size-5 text-emerald-500" />
						{t("support.title")}
					</DialogTitle>
					<DialogDescription>{t("support.description")}</DialogDescription>
				</DialogHeader>

				{isSuccess ? (
					<div
						className={`flex flex-col items-center gap-2 py-6 text-center transition-opacity duration-1000 ease-out ${
							isSuccessFading ? "opacity-0" : "opacity-100"
						}`}
					>
						<div className="flex size-12 items-center justify-center rounded-full bg-emerald-500/10">
							<LifeBuoy className="size-6 text-emerald-500" />
						</div>
						<p className="text-sm font-medium">{t("support.messageSent")}</p>
						<p className="text-xs text-muted-foreground">
							{t("support.followUpSoon")}
						</p>
					</div>
				) : (
					<form onSubmit={handleSubmit} className="grid gap-4">
						<div className="grid gap-2">
							<Label htmlFor="support-type">{t("support.type")}</Label>
							<Select
								value={type}
								onValueChange={(v) => setType(v as SupportType)}
							>
								<SelectTrigger id="support-type">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="bug">{t("support.bug")}</SelectItem>
									<SelectItem value="feature_request">
										{t("support.featureRequest")}
									</SelectItem>
									<SelectItem value="question">
										{t("support.question")}
									</SelectItem>
								</SelectContent>
							</Select>
						</div>

						<div className="grid gap-2">
							<Label htmlFor="support-subject">{t("support.subject")}</Label>
							<Input
								id="support-subject"
								placeholder={t("support.subjectPlaceholder")}
								value={subject}
								onChange={(e) => setSubject(e.target.value)}
								required
							/>
						</div>

						<div className="grid gap-2">
							<Label htmlFor="support-message">{t("support.message")}</Label>
							<Textarea
								id="support-message"
								placeholder={t("support.messagePlaceholder")}
								value={message}
								onChange={(e) => setMessage(e.target.value)}
								rows={4}
								required
							/>
						</div>

						<div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/20 px-3 py-2">
							<Checkbox
								id="support-send-copy"
								checked={sendCopyToRequester}
								onCheckedChange={(value) =>
									setSendCopyToRequester(Boolean(value))
								}
							/>
							<div className="grid gap-0.5">
								<Label htmlFor="support-send-copy" className="text-sm">
									{t("support.sendCopyToInbox")}
								</Label>
								<p className="text-xs text-muted-foreground">
									{t("support.sendCopyDescription")}
								</p>
							</div>
						</div>

						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								onClick={() => handleOpenChange(false)}
								disabled={isSubmitting}
							>
								{t("support.cancel")}
							</Button>
							<Button
								type="submit"
								disabled={isSubmitting || !subject.trim() || !message.trim()}
							>
								{isSubmitting ? (
									<>
										<Loader2 className="size-4 animate-spin" />
										{t("support.sending")}
									</>
								) : (
									t("support.sendToTeam")
								)}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}
