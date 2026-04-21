import { auth } from "@repo/auth/server";
import { NextResponse } from "next/server";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const supportSchema = z.object({
	subject: z.string().min(1).max(200),
	message: z.string().min(1).max(5000),
	type: z.enum(["bug", "feature_request", "question"]),
	workspaceSlug: z.string().min(1),
});

// ---------------------------------------------------------------------------
// Label mapping — type → Linear label id (or name)
// ---------------------------------------------------------------------------

const TYPE_LABEL_MAP: Record<z.infer<typeof supportSchema>["type"], string> = {
	bug: "Bug",
	feature_request: "Feature",
	question: "Question",
};

// ---------------------------------------------------------------------------
// Linear GraphQL mutation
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

	const { subject, message, type, workspaceSlug } = parsed.data;
	const userEmail = authState.user?.email ?? "unknown";

	const apiKey = process.env.LINEAR_API_KEY;
	if (!apiKey) {
		// LINEAR_API_KEY is not configured — log the submission so it isn't lost
		// and return a success response so the UI doesn't surface an error to the user.
		console.warn(
			"[support] LINEAR_API_KEY is not configured — logging submission instead",
			{
				userEmail,
				workspaceSlug,
				type,
				subject,
				message,
			},
		);
		return NextResponse.json({
			ok: true,
			issue: null,
			note: "received",
		});
	}

	// Build the description with context
	const description = [
		`**Type:** ${type.replace("_", " ")}`,
		`**User:** ${userEmail}`,
		`**Workspace:** ${workspaceSlug}`,
		"",
		"---",
		"",
		message,
	].join("\n");

	const labelName = TYPE_LABEL_MAP[type];

	try {
		const response = await fetch("https://api.linear.app/graphql", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: apiKey,
			},
			body: JSON.stringify({
				query: LINEAR_CREATE_ISSUE,
				variables: {
					input: {
						title: `[Support] ${subject}`,
						description,
						teamId: process.env.LINEAR_TEAM_ID ?? undefined,
						labels: [{ name: labelName }],
					},
				},
			}),
		});

		if (!response.ok) {
			const text = await response.text().catch(() => "");
			console.error("[support] Linear API error:", response.status, text);
			return NextResponse.json({ error: "linear_api_error" }, { status: 502 });
		}

		const result = (await response.json()) as {
			data?: {
				issueCreate?: { success: boolean; issue?: { id: string; url: string } };
			};
			errors?: Array<{ message: string }>;
		};

		if (result.errors?.length) {
			console.error("[support] Linear GraphQL errors:", result.errors);
			return NextResponse.json(
				{ error: "linear_graphql_error" },
				{ status: 502 },
			);
		}

		return NextResponse.json({
			ok: true,
			issue: result.data?.issueCreate?.issue ?? null,
		});
	} catch (error) {
		console.error("[support] Unexpected error:", error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};
