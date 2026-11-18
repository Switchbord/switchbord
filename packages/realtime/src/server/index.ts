/**
 * @repo/realtime/server — server-only realtime helpers (BORD-1111).
 *
 * Never import this entry from browser code. The AppSync publisher, the relay
 * flush and the ticket signer land in follow-up PRs (impl/adr/rt.md §8); this
 * entry starts with the flag resolver they all share.
 */
export {
	type RealtimeBackend,
	realtimePublishesToAppSync,
	realtimePublishesToSupabase,
	resolveRealtimeBackend,
} from "../v2/contract";
