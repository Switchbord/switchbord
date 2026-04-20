"use client";

import { Button } from "@repo/design-system/components/ui/button";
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
import { useState } from "react";

type SupportType = "bug" | "feature_request" | "question";

interface SupportDialogProps {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly workspaceSlug: string;
}

export function SupportDialog({
	open,
	onOpenChange,
	workspaceSlug,
}: SupportDialogProps) {
	const [subject, setSubject] = useState("");
	const [message, setMessage] = useState("");
	const [type, setType] = useState<SupportType>("question");
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [isSuccess, setIsSuccess] = useState(false);
	const t = useTranslations();

	const resetForm = () => {
		setSubject("");
		setMessage("");
		setType("question");
		setIsSubmitting(false);
		setIsSuccess(false);
	};

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen) {
			resetForm();
		}
		onOpenChange(nextOpen);
	};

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
				}),
			});

			if (!response.ok) {
				throw new Error("Failed to submit support request");
			}

			setIsSuccess(true);
			setTimeout(() => handleOpenChange(false), 1500);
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
					<div className="flex flex-col items-center gap-2 py-6 text-center">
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
