// BORD-853: the Flow-response interpretation helpers now live in @repo/domain
// (gb-agent-connector-payload) so the proactive worker path can reuse the EXACT
// same redacted Flow-response logic the manual path uses. This module re-exports
// them to keep the app's `@/lib/inbox-flow-response` import surface stable.
export {
	type FlowResponseEntry,
	getFlowResponseEntries,
	getFlowResponseForMessage,
	shouldRenderFlowResponseBubble,
} from "@repo/domain";
