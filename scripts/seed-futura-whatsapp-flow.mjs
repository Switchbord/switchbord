#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const args = new Set(process.argv.slice(2));
const hasFlag = (name) => args.has(name);
const valueAfter = (name) => {
	const prefix = `${name}=`;
	const match = [...args].find((arg) => arg.startsWith(prefix));
	return match ? match.slice(prefix.length) : undefined;
};

const dryRun = hasFlag("--dry-run") || process.env.DRY_RUN !== "false";
const publishJourney =
	hasFlag("--publish-journey") || process.env.PUBLISH_JOURNEY === "true";
const workspaceId = valueAfter("--workspace-id") ?? process.env.WORKSPACE_ID;
const channelId = valueAfter("--channel-id") ?? process.env.CHANNEL_ID;
const createdBy = valueAfter("--created-by") ?? process.env.CREATED_BY_USER_ID;
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

const root = resolve(import.meta.dirname, "..");
const supabaseImportRoot = resolve(root, "packages/database");
const flowPath = resolve(
	root,
	"planning/flows/futura_prd_v11_qualification.flow.json",
);
const journeyPath = resolve(
	root,
	"planning/campaigns/futura-flow-followup-journey.json",
);
const flowSlug = "futura_prd_v11_qualification";
const journeyKey = "futura_prd_v11_flow_followup";

const usage = () => {
	console.error(`Usage:
  DRY_RUN=true WORKSPACE_ID=<uuid> [CHANNEL_ID=<uuid>] [CREATED_BY_USER_ID=<uuid>] \\
    NEXT_PUBLIC_SUPABASE_URL=<url> SUPABASE_SERVICE_ROLE_KEY=<service-role> \\
    node scripts/seed-futura-whatsapp-flow.mjs [--dry-run] [--publish-journey]

Defaults to dry-run. Set DRY_RUN=false to write. --publish-journey also creates a journey_versions snapshot and marks the journey published; omit it to keep the journey as draft.`);
};

if (!workspaceId) {
	usage();
	throw new Error("WORKSPACE_ID is required");
}

const flowJson = JSON.parse(await readFile(flowPath, "utf8"));
const journeyArtifact = JSON.parse(await readFile(journeyPath, "utf8"));
const journeyGraph = JSON.parse(JSON.stringify(journeyArtifact.graph));
const sendFlowNode = journeyGraph.nodes.find(
	(node) => node.id === "send_futura_flow",
);
if (sendFlowNode?.data?.config) {
	sendFlowNode.data.config.flowId = flowSlug;
	sendFlowNode.data.config.startScreenId = "INTRO";
	sendFlowNode.data.config.body =
		"Ti preparo il seguito Futura: rispondi a poche domande su periodo, persone e preferenze.";
	sendFlowNode.data.config.initialData = {
		source: "campaign_response",
		campaignId: "{{triggerContext.campaignId}}",
		campaignRecipientId: "{{triggerContext.campaignRecipientId}}",
		buttonId: "{{triggerContext.buttonId}}",
		inboundMessageId: "{{triggerContext.inboundMessageId}}",
		initialIntent: "{{triggerContext.buttonId}}",
	};
}

const journeyDefinition = {
	key: journeyKey,
	metadata: {
		key: journeyKey,
		source: "planning/campaigns/futura-flow-followup-journey.json",
		flowSlug,
	},
	...journeyGraph,
};

const now = new Date().toISOString();
const flowPayload = {
	workspace_id: workspaceId,
	channel_id: channelId || null,
	name: "Futura PRD v1.1 qualification",
	slug: flowSlug,
	categories: ["OTHER"],
	flow_json_version: flowJson.version ?? "5.0",
	data_api_version: flowJson.data_api_version ?? null,
	meta_flow_id: null,
	meta_status: "draft",
	local_status: "draft",
	flow_json: flowJson,
	validation_errors: [],
	preview_url: null,
	endpoint_uri: null,
	last_uploaded_flow_json_hash: null,
	published_flow_json_hash: null,
	created_by: createdBy ?? null,
	updated_at: now,
};

const journeyPayload = {
	workspace_id: workspaceId,
	name: "Futura PRD v1.1 Flow follow-up",
	description:
		"Prototype journey that sends the Futura PRD v1.1 WhatsApp Flow after campaign button replies and hands completed responses to sales.",
	trigger: "webhook",
	status: publishJourney ? "published" : "draft",
	definition: journeyDefinition,
	created_by: createdBy ?? null,
	updated_by: createdBy ?? null,
	updated_at: now,
	...(publishJourney ? { last_published_at: now } : {}),
};

const redact = (payload) => ({
	...payload,
	workspace_id: "<WORKSPACE_ID>",
	channel_id: payload.channel_id ? "<CHANNEL_ID>" : null,
	created_by: payload.created_by ? "<CREATED_BY_USER_ID>" : null,
	updated_by: payload.updated_by ? "<CREATED_BY_USER_ID>" : null,
});

console.log(
	JSON.stringify(
		{
			dryRun,
			publishJourney,
			flow: redact(flowPayload),
			journey: redact(journeyPayload),
		},
		null,
		2,
	),
);

if (publishJourney) {
	throw new Error(
		"--publish-journey is intentionally disabled until the Flow row has a real Meta flow id and published status. Seed as draft, publish/sync in Meta, then publish the journey from the app after verification.",
	);
}

if (dryRun) {
	console.log(
		"Dry-run only; no Supabase writes performed. Set DRY_RUN=false to write.",
	);
	process.exit(0);
}

if (!url || !key) {
	usage();
	throw new Error(
		"NEXT_PUBLIC_SUPABASE_URL/SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when DRY_RUN=false",
	);
}

const { createRequire } = await import("node:module");
const requireFromDatabasePackage = createRequire(
	`${supabaseImportRoot}/package.json`,
);
const { createClient } = requireFromDatabasePackage("@supabase/supabase-js");
const supabase = createClient(url, key, {
	auth: { persistSession: false, autoRefreshToken: false },
});

if (channelId) {
	const channelCheck = await supabase
		.from("channels")
		.select("id")
		.eq("workspace_id", workspaceId)
		.eq("id", channelId)
		.maybeSingle();
	if (channelCheck.error)
		throw new Error(`channel check failed: ${channelCheck.error.message}`);
	if (!channelCheck.data)
		throw new Error("CHANNEL_ID was not found in WORKSPACE_ID");
}

const flowResult = await supabase
	.from("whatsapp_flows")
	.upsert(flowPayload, { onConflict: "workspace_id,slug" })
	.select("id, slug, local_status, meta_status")
	.single();
if (flowResult.error)
	throw new Error(`upsert whatsapp flow failed: ${flowResult.error.message}`);

const existingJourney = await supabase
	.from("journeys")
	.select("id, version")
	.eq("workspace_id", workspaceId)
	.eq("name", journeyPayload.name)
	.order("version", { ascending: false })
	.limit(1)
	.maybeSingle();
if (existingJourney.error)
	throw new Error(`lookup journey failed: ${existingJourney.error.message}`);

let journeyId = existingJourney.data?.id;
let journeyVersion = Number(existingJourney.data?.version ?? 1);
if (journeyId) {
	const updateResult = await supabase
		.from("journeys")
		.update(journeyPayload)
		.eq("workspace_id", workspaceId)
		.eq("id", journeyId)
		.select("id, version")
		.single();
	if (updateResult.error)
		throw new Error(`update journey failed: ${updateResult.error.message}`);
	journeyVersion = Number(updateResult.data.version ?? journeyVersion);
} else {
	const insertResult = await supabase
		.from("journeys")
		.insert(journeyPayload)
		.select("id, version")
		.single();
	if (insertResult.error)
		throw new Error(`insert journey failed: ${insertResult.error.message}`);
	journeyId = insertResult.data.id;
	journeyVersion = Number(insertResult.data.version ?? 1);
}

if (publishJourney) {
	const snapshot = await supabase.from("journey_versions").upsert(
		{
			journey_id: journeyId,
			version_number: journeyVersion,
			graph: journeyDefinition,
			created_by: createdBy ?? null,
		},
		{ onConflict: "journey_id,version_number" },
	);
	if (snapshot.error)
		throw new Error(`upsert journey version failed: ${snapshot.error.message}`);
}

console.log(
	JSON.stringify(
		{
			flow: flowResult.data,
			journey: {
				id: journeyId,
				version: journeyVersion,
				status: journeyPayload.status,
			},
		},
		null,
		2,
	),
);
