import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import type { Route } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { formatDateTime } from "@/lib/format-date";
import { requireWorkspaceFeatureAccess } from "@/lib/settings-auth";
import { loadReplyWorklist } from "./worklist";

export const metadata = { title: "Campaign replies" };

export default async function RepliesPage({
	params,
	searchParams,
}: {
	params: Promise<{ campaignId: string }>;
	searchParams: Promise<{ page?: string | string[] }>;
}) {
	const { workspaceId } = await requireWorkspaceFeatureAccess(
		"contactManagement",
		{
			existingMembershipOnly: true,
			preloadAppShell: false,
		},
	).catch((error: unknown) => {
		if (error instanceof Error && error.message === "unauthenticated")
			redirect("/sign-in" as Route);
		notFound();
	});
	const { campaignId } = await params;
	const pageParam = (await searchParams).page ?? "1";
	if (
		!z.uuid().safeParse(campaignId).success ||
		typeof pageParam !== "string" ||
		!/^[1-9]\d{0,3}$/.test(pageParam)
	)
		notFound();
	const page = Number(pageParam);
	const result = await loadReplyWorklist(workspaceId, campaignId, page).catch(
		() => null,
	);
	return (
		<main className="mx-auto flex max-w-4xl flex-col gap-5 px-4 pt-6 pb-24 text-sm sm:px-8">
			<nav className="flex items-center justify-between">
				<a className="underline" href="/campaigns">
					Back to campaigns
				</a>
				<Button asChild variant="outline" size="sm">
					<a href={`?page=${page}`}>Refresh</a>
				</Button>
			</nav>
			<header className="space-y-2">
				<h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">
					Campaign replies{result ? ` · ${result.name}` : ""}
				</h1>
				<p className="text-muted-foreground">
					Only the first routed button reply per recipient is shown, and only if
					it quotes this campaign. Later messages may be unrelated. Check Inbox
					for new messages and drafts before responding.
				</p>
			</header>
			{!result ? (
				<p role="alert">
					Campaign replies unavailable. Check your workspace or refresh.
				</p>
			) : (
				<>
					<p className="text-muted-foreground">
						Page {page} · Checked {formatDateTime(result.checkedAt)} · Read only
					</p>
					{result.withheld > 0 && (
						<p role="alert" className="text-destructive">
							Unverified responses hidden on this page: {result.withheld}.
						</p>
					)}
					{!result.rows.length && !result.withheld && (
						<p>
							No routed replies recorded on this page. Other replies may be in
							Inbox.
						</p>
					)}
					{result.rows.length > 0 && (
						<ul className="divide-y rounded-xl border bg-card">
							{result.rows.map((row) => (
								<li
									key={row.conversationId}
									className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center"
								>
									<div className="min-w-0 flex-1 space-y-2 [overflow-wrap:anywhere]">
										<div className="flex flex-wrap items-center gap-2">
											<h2 className="font-semibold">{row.name}</h2>
											{row.suppressed ? (
												<Badge variant="destructive">
													Suppressed · do not contact
												</Badge>
											) : row.consentUnknown ? (
												<Badge variant="outline">Check consent</Badge>
											) : null}
											<Badge variant="secondary">
												{row.waiting
													? "No later staff message recorded"
													: row.sent
														? "Staff sent after latest inbound"
														: "Check staff activity"}
											</Badge>
										</div>
										<p dir="auto">{row.preview || "Preview unavailable"}</p>
										<div className="space-y-1 text-xs text-muted-foreground">
											<p>
												Campaign reply{" "}
												{row.replyTitle && <bdi>“{row.replyTitle}” </bdi>}
												{formatDateTime(row.replyAt)} · Latest inbound{" "}
												{formatDateTime(row.latestAt)}
											</p>
											{row.staffAt && (
												<p>
													Last staff message · {row.staffStatus} ·{" "}
													{formatDateTime(row.staffAt)}
												</p>
											)}
											{row.pendingDraft && (
												<p className="font-medium text-foreground">
													{row.pendingDraft === "stale"
														? "Pending draft predates latest inbound"
														: "Pending draft"}
												</p>
											)}
											<p>
												{row.expired
													? "Window expired"
													: row.templateOnly
														? "Template only"
														: row.expires
															? "Window closes"
															: "Window unknown"}
												{row.expires && ` · ${formatDateTime(row.expires)}`}
											</p>
										</div>
									</div>
									<Button asChild variant="outline" size="sm">
										<a
											href={`/inbox?conversation=${row.conversationId}&campaignReply=1`}
											target="_blank"
											rel="noopener noreferrer"
										>
											Open in Inbox
										</a>
									</Button>
								</li>
							))}
						</ul>
					)}
					<nav className="flex justify-between">
						{page > 1 && (
							<a className="underline" href={`?page=${page - 1}`}>
								Previous page
							</a>
						)}
						{result.more &&
							(page < 9999 ? (
								<a className="ml-auto underline" href={`?page=${page + 1}`}>
									Next page
								</a>
							) : (
								<span>Page limit reached</span>
							))}
					</nav>
				</>
			)}
		</main>
	);
}
