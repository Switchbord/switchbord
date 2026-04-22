"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { useLocalStorage } from "../../hooks/use-local-storage";

/**
 * Dismissible help card mounted above the template editor.
 *
 * Surfaces the top Meta-review rules so less-technical authors can avoid the
 * common rejection reasons before they submit. The dismissed state is kept in
 * localStorage so returning users aren't nagged on every visit.
 */
export function TemplateHelpCard() {
	const [dismissed, setDismissed] = useLocalStorage(
		"template-help-dismissed",
		false,
	);
	if (dismissed) return null;
	return (
		<Card className="mb-4 bg-muted/30 border-dashed">
			<CardHeader className="flex-row items-center justify-between">
				<CardTitle className="text-sm">
					Tips for templates that pass Meta review
				</CardTitle>
				<Button onClick={() => setDismissed(true)} size="sm" variant="ghost">
					Dismiss
				</Button>
			</CardHeader>
			<CardContent className="text-sm text-muted-foreground space-y-1">
				<ul className="list-disc pl-4">
					<li>
						Don’t start or end your message body with a variable (
						<code>{"{{1}}"}</code>).
					</li>
					<li>
						Don’t place two variables adjacent with only punctuation between
						them.
					</li>
					<li>
						Every variable needs a meaningful example value (not just a number).
					</li>
					<li>Aim for at least 5 words of static text per variable.</li>
					<li>Marketing templates must include an Unsubscribe button.</li>
					<li>
						Header max 60 chars, body max 1024, footer max 60, button text max
						25.
					</li>
				</ul>
				<a
					className="text-primary underline"
					href="https://docs.switchbord.ai/whatsapp/template-rules"
					rel="noreferrer"
					target="_blank"
				>
					Full rules →
				</a>
			</CardContent>
		</Card>
	);
}
