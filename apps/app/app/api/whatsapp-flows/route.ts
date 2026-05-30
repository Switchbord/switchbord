import {
	listWhatsappFlows,
	type UpsertWhatsappFlowInput,
	upsertWhatsappFlow,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

type AuthSession = Awaited<ReturnType<typeof requireSettingsAccess>>;

type CreateFlowPayload = {
	readonly name?: unknown;
	readonly slug?: unknown;
	readonly categories?: unknown;
	readonly flowJson?: unknown;
	readonly flowJsonVersion?: unknown;
	readonly dataApiVersion?: unknown;
	readonly channelId?: unknown;
	readonly metaFlowId?: unknown;
	readonly metaStatus?: unknown;
	readonly previewUrl?: unknown;
	readonly endpointUri?: unknown;
};

const authError = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

const parseJsonBody = async <T>(request: Request): Promise<T | null> => {
	try {
		return (await request.json()) as T;
	} catch {
		return null;
	}
};

const normalizeSlug = (value: string) =>
	value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 128);

const defaultSlugFromName = (name: string) =>
	normalizeSlug(name) || "draft_flow";

const optionalString = (value: unknown): string | null | undefined => {
	if (value === undefined) return undefined;
	if (value === null) return null;
	return typeof value === "string" ? value : undefined;
};

const buildCreateInput = (
	body: CreateFlowPayload,
	session: AuthSession,
): UpsertWhatsappFlowInput | { error: string; message: string } => {
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name) {
		return { error: "invalid_payload", message: "name is required" };
	}
	if (body.flowJson === undefined) {
		return { error: "invalid_payload", message: "flowJson is required" };
	}
	const slug =
		typeof body.slug === "string" && body.slug.trim()
			? normalizeSlug(body.slug)
			: defaultSlugFromName(name);
	if (!/^[a-z][a-z0-9_]{0,127}$/.test(slug)) {
		return {
			error: "invalid_payload",
			message:
				"slug must start with a letter and contain only lowercase letters, digits, or underscores",
		};
	}
	const categories = Array.isArray(body.categories)
		? body.categories.filter(
				(entry): entry is string => typeof entry === "string",
			)
		: ["OTHER"];
	return {
		workspaceId: session.workspaceId,
		createdBy: session.userId,
		name,
		slug,
		categories: categories.length > 0 ? categories : ["OTHER"],
		flowJson: body.flowJson,
		flowJsonVersion:
			typeof body.flowJsonVersion === "string" ? body.flowJsonVersion : "7.3",
		dataApiVersion: optionalString(body.dataApiVersion),
		channelId: optionalString(body.channelId),
		metaFlowId: optionalString(body.metaFlowId),
		metaStatus: optionalString(body.metaStatus) ?? "draft",
		localStatus: "draft",
		previewUrl: optionalString(body.previewUrl),
		endpointUri: optionalString(body.endpointUri),
	};
};

export const GET = async () => {
	try {
		const session = await requireSettingsAccess();
		const flows = await listWhatsappFlows(session.workspaceId);
		return NextResponse.json({ flows });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};

export const POST = async (request: Request) => {
	try {
		const session = await requireSettingsAccess();
		const body = await parseJsonBody<CreateFlowPayload>(request);
		if (!body) {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}
		const input = buildCreateInput(body, session);
		if ("error" in input) {
			return NextResponse.json(input, { status: 400 });
		}
		const flow = await upsertWhatsappFlow(input);
		return NextResponse.json({ flow }, { status: 201 });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		const message = error instanceof Error ? error.message : "internal_error";
		return NextResponse.json(
			{ error: "create_failed", message },
			{ status: 400 },
		);
	}
};
