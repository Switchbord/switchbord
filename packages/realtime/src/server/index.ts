/**
 * @repo/realtime/server — server-only realtime helpers (BORD-1111).
 *
 * Never import this entry from browser code. Importing it loads no AWS code:
 * credentials and SigV4 are imported on the first publish, and with
 * REALTIME_BACKEND unset (`supabase`) nothing is published at all.
 * Design: impl/adr/rt.md §4.3. The ticket signer lands in a follow-up PR.
 */

export {
	type MintRealtimeTicketInput,
	mintRealtimeTicket,
	REALTIME_TICKET_KID_PATTERN,
	type RealtimeTicketPublicKeys,
	type RealtimeTicketVerification,
	verifyRealtimeTicket,
} from "../ticket/ticket";
export {
	type RealtimeBackend,
	realtimePublishesToAppSync,
	realtimePublishesToSupabase,
	resolveRealtimeBackend,
} from "../v2/contract";
export {
	APPSYNC_MAX_PUBLISH_REQUEST_BYTES,
	AppSyncPublishError,
	type AppSyncPublishErrorReason,
	type AppSyncPublisher,
	type AppSyncPublisherOptions,
	type AppSyncPublishResult,
	createAppSyncPublisher,
	createAppSyncPublisherFromEnv,
} from "./appsync-publisher";
export {
	type AwsCredentialProvider,
	type AwsCredentials,
	getRealtimeCredentialProvider,
	REALTIME_ROLE_SESSION_NAME,
	REALTIME_ROLE_SESSION_SECONDS,
	type RealtimeCredentialSource,
	resetRealtimeCredentialsForTests,
	resolveRealtimeCredentialSource,
} from "./credentials";
export {
	REALTIME_DEFAULT_PUBLISH_TIMEOUT_MS,
	REALTIME_DEFAULT_REGION,
	RealtimeConfigError,
	type RealtimeEnvSource,
	type RealtimeServerEnv,
	readRealtimeServerEnv,
} from "./env";
export {
	buildRealtimeChangesFrames,
	buildRealtimeSignalFrame,
	RealtimeFrameError,
	serializeRealtimeFrame,
} from "./frames";
export {
	type FlushWorkspaceOptions,
	type FlushWorkspaceResult,
	flushWorkspaceChanges,
	getRealtimeRelayOwner,
	getRealtimeRelayStats,
	publishRealtimeSignal,
	REALTIME_FLUSH_BUDGET_MS,
	REALTIME_FLUSH_MAX_PASSES,
	REALTIME_RELAY_BATCH_LIMIT,
	REALTIME_RELAY_LEASE_SECONDS,
	REALTIME_RELAY_MAX_ROUNDS,
	type RealtimeRelayDb,
	type RealtimeRelayErrorReason,
	type RealtimeRelayStats,
	type RealtimeRpcResult,
	type RealtimeSweepOptions,
	type RealtimeSweepResult,
	realtimeRelayIdle,
	resetRealtimeRelayForTests,
	runRealtimeRelaySweep,
	scheduleRealtimeFlush,
} from "./relay";
export {
	AwsRequestTimeoutError,
	type FetchLike,
	type SignedAwsFetchInit,
	type SignedAwsResponse,
	signedAwsFetch,
} from "./signed-fetch";
