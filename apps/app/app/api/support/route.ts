import { auth } from "@repo/auth/server";
import { resolveCallerWorkspace } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { APP_PACKAGE_VERSION, resolveAppBuildId } from "@/lib/app-version";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const supportSchema = z.object({
	subject: z.string().min(1).max(200),
	message: z.string().min(1).max(5000),
	type: z.enum(["bug", "feature_request", "question"]),
	workspaceSlug: z.string().min(1),
	sendCopyToRequester: z.boolean().optional().default(false),
	clientContext: z
		.object({
			currentPath: z.string().max(2048).optional(),
			currentHash: z.string().max(2048).optional(),
			pageTitle: z.string().max(512).optional(),
			appVersion: z.string().max(64).optional(),
			buildVersion: z.string().max(128).optional(),
			locale: z.string().max(128).optional(),
			timezone: z.string().max(128).optional(),
			viewport: z.string().max(128).optional(),
			submittedAt: z.string().max(128).optional(),
			userAgent: z.string().max(1024).optional(),
		})
		.optional()
		.default({}),
});

type SupportInput = z.infer<typeof supportSchema>;

// ---------------------------------------------------------------------------
// Label mapping — type → Linear label id (or name)
// ---------------------------------------------------------------------------

const TYPE_LABEL_MAP: Record<SupportInput["type"], string> = {
	bug: "Bug",
	feature_request: "Feature",
	question: "Question",
};

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

const LINEAR_CREATE_ISSUE = `
  mutation CreateIssue($input: IssueCreateInput!) {
    issueCreate(input: $input) {
      success
      issue {
        id
        url
      }
    }
  }
`;

const RESEND_SEND_EMAIL_URL = "https://api.resend.com/emails";
const SUPPORT_INBOX_EMAIL = "info@switchbord.ai";
const DEFAULT_RESEND_FROM_EMAIL = "info@switchbord.ai";

type LinearIssue = { id: string; url: string };

type SupportMetadata = {
	receivedAt: string;
	userEmail: string;
	workspaceSlug: string;
	type: SupportInput["type"];
	subject: string;
	message: string;
	currentWindow: string;
	pageTitle: string;
	clientLocale: string;
	clientTimezone: string;
	clientViewport: string;
	clientSubmittedAt: string;
	appVersion: string;
	buildVersion: string;
	runtimeVersionTag: string;
	requestUrl: string;
	requestIp: string;
	requestUserAgent: string;
	requestId: string;
	linearIssueUrl: string;
	linearIssueId: string;
};

type SendEmailResult = {
	ok: boolean;
	emailId: string | null;
	error: string | null;
};

const toKnownValue = (value: string | undefined) => {
	const normalized = value?.trim();
	return normalized && normalized.length > 0 ? normalized : "unknown";
};

const resolveWindowDescriptor = (context: SupportInput["clientContext"]) => {
	const path = toKnownValue(context.currentPath);
	const hash = context.currentHash?.trim() ?? "";
	if (hash.length === 0 || path === "unknown") {
		return path;
	}
	return `${path}${hash}`;
};

const buildLinearDescription = (meta: SupportMetadata) => {
	const normalizedType = meta.type.replaceAll("_", " ");

	return [
		`**Type:** ${normalizedType}`,
		`**User:** ${meta.userEmail}`,
		`**Workspace:** ${meta.workspaceSlug}`,
		`**Received at (UTC):** ${meta.receivedAt}`,
		`**Current window:** ${meta.currentWindow}`,
		`**Page title:** ${meta.pageTitle}`,
		`**Client locale:** ${meta.clientLocale}`,
		`**Client timezone:** ${meta.clientTimezone}`,
		`**Viewport:** ${meta.clientViewport}`,
		`**Client submitted at:** ${meta.clientSubmittedAt}`,
		`**App version:** ${meta.appVersion}`,
		`**Build version:** ${meta.buildVersion}`,
		`**Runtime version tag:** ${meta.runtimeVersionTag}`,
		`**Requester IP:** ${meta.requestIp}`,
		`**Requester user-agent:** ${meta.requestUserAgent}`,
		`**Vercel request id:** ${meta.requestId}`,
		"",
		"---",
		"",
		meta.message,
	].join("\n");
};

const buildSupportInboxEmailText = (meta: SupportMetadata) =>
	[
		"Switchbord support intake backup",
		"",
		`Received at (UTC): ${meta.receivedAt}`,
		`User email: ${meta.userEmail}`,
		`Workspace slug: ${meta.workspaceSlug}`,
		`Type: ${meta.type}`,
		`Subject: ${meta.subject}`,
		"",
		`Current window: ${meta.currentWindow}`,
		`Page title: ${meta.pageTitle}`,
		`Client locale: ${meta.clientLocale}`,
		`Client timezone: ${meta.clientTimezone}`,
		`Viewport: ${meta.clientViewport}`,
		`Client submitted at: ${meta.clientSubmittedAt}`,
		`App version: ${meta.appVersion}`,
		`Build version: ${meta.buildVersion}`,
		`Runtime version tag: ${meta.runtimeVersionTag}`,
		`Request URL: ${meta.requestUrl}`,
		`Requester IP (x-forwarded-for): ${meta.requestIp}`,
		`Requester User-Agent: ${meta.requestUserAgent}`,
		`Vercel request id: ${meta.requestId}`,
		`Linear issue ID: ${meta.linearIssueId}`,
		`Linear issue URL: ${meta.linearIssueUrl}`,
		"",
		"Message:",
		meta.message,
	].join("\n");

const buildRequesterCopyEmailText = (meta: SupportMetadata) =>
	[
		"We received your Switchbord support request.",
		"",
		`Received at (UTC): ${meta.receivedAt}`,
		`Workspace slug: ${meta.workspaceSlug}`,
		`Type: ${meta.type}`,
		`Subject: ${meta.subject}`,
		`Current window: ${meta.currentWindow}`,
		`App version: ${meta.appVersion}`,
		`Build version: ${meta.buildVersion}`,
		`Linear issue URL: ${meta.linearIssueUrl}`,
		"",
		"Your message:",
		meta.message,
	].join("\n");

const sendResendTextEmail = async (
	input: {
		apiKey: string | undefined;
		from: string;
		to: readonly string[];
		subject: string;
		text: string;
	},
	logTag: string,
): Promise<SendEmailResult> => {
	if (!input.apiKey || input.apiKey.trim().length === 0) {
		console.warn(`[support] ${logTag}: RESEND_API_KEY is not configured`);
		return { ok: false, emailId: null, error: "resend_api_key_missing" };
	}

	try {
		const response = await fetch(RESEND_SEND_EMAIL_URL, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${input.apiKey}`,
			},
			body: JSON.stringify({
				from: input.from,
				to: input.to,
				subject: input.subject,
				text: input.text,
			}),
		});

		const payload = (await response.json().catch(() => ({}))) as {
			id?: string;
			message?: string;
			error?: string;
		};

		if (!response.ok) {
			const message =
				payload.message ?? payload.error ?? `http_${response.status}`;
			console.error(
				`[support] ${logTag}: Resend API error`,
				response.status,
				message,
			);
			return { ok: false, emailId: null, error: message };
		}

		return {
			ok: true,
			emailId: payload.id ?? null,
			error: null,
		};
	} catch (error) {
		console.error(`[support] ${logTag}: Unexpected Resend error`, error);
		return {
			ok: false,
			emailId: null,
			error: error instanceof Error ? error.message : "unknown_resend_error",
		};
	}
};

// ---------------------------------------------------------------------------
// POST /api/support
// ---------------------------------------------------------------------------

export const POST = async (request: Request): Promise<NextResponse> => {
	const authState = await auth();
	if (!authState.userId) {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return NextResponse.json({ error: "invalid_json" }, { status: 400 });
	}

	const parsed = supportSchema.safeParse(body);
	if (!parsed.success) {
		return NextResponse.json(
			{ error: "validation_error", details: parsed.error.flatten() },
			{ status: 400 },
		);
	}

	const {
		subject,
		message,
		type,
		workspaceSlug,
		sendCopyToRequester,
		clientContext,
	} = parsed.data;
	const userEmail = authState.user?.email ?? "unknown";
	const callerWorkspace = await resolveCallerWorkspace(authState.userId).catch(
		() => null,
	);
	const resolvedWorkspaceSlug = callerWorkspace?.slug ?? "unknown";
	if (!callerWorkspace) {
		console.warn(
			"[support] Could not resolve caller workspace membership; using unknown workspace slug",
			{ userId: authState.userId },
		);
	}
	const receivedAt = new Date().toISOString();
	const runtimeBuildVersion = resolveAppBuildId();
	const runtimeVersionTag = `${APP_PACKAGE_VERSION}+${runtimeBuildVersion}`;
	const supportMetadataBase = {
		receivedAt,
		userEmail,
		workspaceSlug: resolvedWorkspaceSlug,
		type,
		subject,
		message,
		currentWindow: resolveWindowDescriptor(clientContext),
		pageTitle: toKnownValue(clientContext.pageTitle),
		clientLocale: toKnownValue(clientContext.locale),
		clientTimezone: toKnownValue(clientContext.timezone),
		clientViewport: toKnownValue(clientContext.viewport),
		clientSubmittedAt: toKnownValue(clientContext.submittedAt),
		appVersion:
			toKnownValue(clientContext.appVersion) === "unknown"
				? APP_PACKAGE_VERSION
				: toKnownValue(clientContext.appVersion),
		buildVersion:
			toKnownValue(clientContext.buildVersion) === "unknown"
				? runtimeBuildVersion
				: toKnownValue(clientContext.buildVersion),
		runtimeVersionTag,
		requestUrl: request.url,
		requestIp: toKnownValue(
			request.headers.get("x-forwarded-for") ?? undefined,
		),
		requestUserAgent: toKnownValue(
			request.headers.get("user-agent") ?? clientContext.userAgent,
		),
		requestId: toKnownValue(request.headers.get("x-vercel-id") ?? undefined),
	} as const;

	const labelName = TYPE_LABEL_MAP[type];
	let issue: LinearIssue | null = null;
	let linearStatus: "created" | "not_configured" | "failed" = "not_configured";

	const linearApiKey = process.env.LINEAR_API_KEY;
	if (!linearApiKey) {
		console.warn(
			"[support] LINEAR_API_KEY is not configured — intake will use email backup only",
			{
				userEmail,
				workspaceSlug: resolvedWorkspaceSlug,
				type,
				subject,
			},
		);
	} else {
		try {
			const response = await fetch("https://api.linear.app/graphql", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: linearApiKey,
				},
				body: JSON.stringify({
					query: LINEAR_CREATE_ISSUE,
					variables: {
						input: {
							title: `[Support] ${subject}`,
							description: buildLinearDescription({
								...supportMetadataBase,
								linearIssueId: "pending",
								linearIssueUrl: "pending",
							}),
							teamId: process.env.LINEAR_TEAM_ID ?? undefined,
							labels: [{ name: labelName }],
						},
					},
				}),
			});

			if (!response.ok) {
				const text = await response.text().catch(() => "");
				console.error(
					"[support] Linear API error:",
					response.status,
					text.length > 0
						? "linear_api_error_body_received"
						: "linear_api_error",
				);
				linearStatus = "failed";
			} else {
				const result = (await response.json()) as {
					data?: {
						issueCreate?: {
							success: boolean;
							issue?: { id: string; url: string };
						};
					};
					errors?: Array<{ message: string }>;
				};

				if (result.errors?.length) {
					console.error("[support] Linear GraphQL errors:", result.errors);
					linearStatus = "failed";
				} else {
					issue = result.data?.issueCreate?.issue ?? null;
					linearStatus = issue ? "created" : "failed";
					if (!issue) {
						console.error(
							"[support] Linear issueCreate returned no issue payload",
						);
					}
				}
			}
		} catch (error) {
			console.error("[support] Unexpected Linear error:", error);
			linearStatus = "failed";
		}
	}

	const supportMetadata: SupportMetadata = {
		...supportMetadataBase,
		linearIssueId: issue?.id ?? "not_created",
		linearIssueUrl: issue?.url ?? "not_created",
	};

	const resendApiKey = process.env.RESEND_API_KEY;
	const resendFromEmail =
		process.env.RESEND_FROM_EMAIL?.trim() || DEFAULT_RESEND_FROM_EMAIL;

	const backupEmailResult = await sendResendTextEmail(
		{
			apiKey: resendApiKey,
			from: resendFromEmail,
			to: [SUPPORT_INBOX_EMAIL],
			subject: `[Support Intake] ${subject}`,
			text: buildSupportInboxEmailText(supportMetadata),
		},
		"backup-email",
	);

	let requesterCopyStatus:
		| "sent"
		| "failed"
		| "not_requested"
		| "skipped_no_user_email" = "not_requested";
	const backupEmailStatus = backupEmailResult.ok ? "sent" : "failed";
	const intakeOk = linearStatus === "created" || backupEmailStatus === "sent";

	if (sendCopyToRequester) {
		if (userEmail === "unknown") {
			requesterCopyStatus = "skipped_no_user_email";
		} else {
			const requesterCopyResult = await sendResendTextEmail(
				{
					apiKey: resendApiKey,
					from: resendFromEmail,
					to: [userEmail],
					subject: `[Support Copy] ${subject}`,
					text: buildRequesterCopyEmailText(supportMetadata),
				},
				"requester-copy-email",
			);
			requesterCopyStatus = requesterCopyResult.ok ? "sent" : "failed";
		}
	}

	const responseBody = {
		ok: intakeOk,
		issue,
		note: intakeOk ? (issue ? "created" : "received") : "failed",
		channels: {
			linear: linearStatus,
			backupEmail: backupEmailStatus,
			requesterCopy: requesterCopyStatus,
		},
	};

	if (!intakeOk) {
		return NextResponse.json(responseBody, { status: 502 });
	}

	return NextResponse.json(responseBody);
};
