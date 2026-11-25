/**
 * @repo/realtime/v2 — browser-safe realtime v2 (BORD-1102 / BORD-1111):
 * the event contract, the AppSync Events transport, the seq tracker and
 * `subscribeToWorkspaceV2()` (impl/adr/rt.md §4.2, §4.6).
 */
export * from "./appsync-transport";
export * from "./contract";
export * from "./seq-tracker";
export * from "./subscribe-v2";
