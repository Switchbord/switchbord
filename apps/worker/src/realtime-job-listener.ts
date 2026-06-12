import { createAdminClient } from "@repo/database";
import type { Logger } from "@repo/observability";

/** The admin Supabase client type, derived from the factory to avoid a direct
 * @supabase/supabase-js dependency in the worker package. */
type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * BORD-835: self-healing Realtime outbox-job listener.
 *
 * The worker opens a Supabase Realtime `postgres_changes` subscription on
 * `outbox_jobs` so a freshly-inserted pending job triggers an immediate worker
 * cycle instead of waiting for the next poll tick. This is purely a latency
 * optimization — `startWorker()` keeps a 1 s polling fallback, so correctness
 * never depends on the Realtime channel being up.
 *
 * INCIDENT (June 2026): the previous implementation only logged on
 * `CHANNEL_ERROR` / `TIMED_OUT`. Across repeated Railway reconnects/restarts
 * (especially hard SIGKILL where graceful shutdown never runs), the underlying
 * `realtime.subscription` rows / `realtime_subscription_manager` backends
 * accumulated server-side and eventually pinned every Supabase pool slot,
 * exhausting the connection pool (`ECHECKOUTTIMEOUT`) and surfacing as
 * Cloudflare 522s on every PostgREST path — including webhook ingest.
 *
 * Fix: on any non-healthy channel state, explicitly REMOVE the wedged channel
 * (so its server-side subscription is released) and resubscribe on the SAME
 * client with bounded exponential backoff. We reuse one client for the
 * process lifetime to avoid leaking sockets, and dispose cleanly on shutdown.
 */

const CHANNEL_NAME = "outbox-job-watcher";
const BASE_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const HEALTHY_RESET_DELAY_MS = 30_000;

export interface RealtimeJobListenerOptions {
	/** Called whenever a new pending outbox_jobs row is observed. */
	readonly onPendingJob: () => void;
	readonly logger: Pick<Logger, "info" | "warn" | "error" | "debug">;
	/** Optional Sentry-style breadcrumb sink for channel error states. */
	readonly captureMessage?: (
		message: string,
		extra: Record<string, unknown>,
	) => void;
	/** Injectable for tests; defaults to the real admin client. */
	readonly createClient?: () => AdminClient;
	/** Injectable timer for tests; defaults to global setTimeout. */
	readonly setTimer?: (
		cb: () => void,
		ms: number,
	) => ReturnType<typeof setTimeout>;
	readonly clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
	readonly baseReconnectDelayMs?: number;
	readonly maxReconnectDelayMs?: number;
	/** How long a channel must stay SUBSCRIBED before the backoff counter is
	 * reset to zero. Guards against a flapping connection flooring the cadence. */
	readonly healthyResetDelayMs?: number;
}

export interface RealtimeJobListenerHandle {
	/** Tear down the channel + client. Idempotent. */
	readonly stop: () => Promise<void>;
	/** Current consecutive reconnect attempt count (for tests/telemetry). */
	readonly getReconnectAttempts: () => number;
}

/**
 * Start the self-healing listener. Returns a handle whose `stop()` releases the
 * channel and client. Safe to call once per process.
 */
export const startRealtimeJobListener = (
	options: RealtimeJobListenerOptions,
): RealtimeJobListenerHandle => {
	const {
		onPendingJob,
		logger,
		captureMessage,
		createClient = createAdminClient,
		setTimer = (cb, ms) => setTimeout(cb, ms),
		clearTimer = (handle) => clearTimeout(handle),
		baseReconnectDelayMs = BASE_RECONNECT_DELAY_MS,
		maxReconnectDelayMs = MAX_RECONNECT_DELAY_MS,
		healthyResetDelayMs = HEALTHY_RESET_DELAY_MS,
	} = options;

	const client = createClient();
	let reconnectAttempts = 0;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let healthyResetTimer: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;
	// biome-ignore lint/suspicious/noExplicitAny: RealtimeChannel type varies across stub versions
	let currentChannel: any = null;

	const clearReconnectTimer = () => {
		if (reconnectTimer !== null) {
			clearTimer(reconnectTimer);
			reconnectTimer = null;
		}
		if (healthyResetTimer !== null) {
			clearTimer(healthyResetTimer);
			healthyResetTimer = null;
		}
	};

	const removeCurrentChannel = async () => {
		if (currentChannel === null) {
			return;
		}
		const channel = currentChannel;
		currentChannel = null;
		try {
			// Releasing the channel removes the server-side realtime.subscription
			// row so wedged subscription-manager backends cannot accumulate.
			await client.removeChannel(channel);
		} catch (err) {
			logger.warn("Failed to remove realtime channel during teardown", { err });
		}
	};

	const scheduleReconnect = () => {
		if (disposed || reconnectTimer !== null) {
			return;
		}
		const delay = Math.min(
			baseReconnectDelayMs * 2 ** reconnectAttempts,
			maxReconnectDelayMs,
		);
		reconnectAttempts += 1;
		logger.warn("Scheduling realtime listener reconnect", {
			attempt: reconnectAttempts,
			delayMs: delay,
		});
		reconnectTimer = setTimer(() => {
			reconnectTimer = null;
			void reconnect();
		}, delay);
	};

	const reconnect = async () => {
		if (disposed) {
			return;
		}
		await removeCurrentChannel();
		subscribe();
	};

	const subscribe = () => {
		if (disposed) {
			return;
		}
		// Build and TRACK the channel BEFORE calling .subscribe(): realtime-js can
		// invoke the status callback synchronously for terminal states (e.g. CLOSED
		// when the socket is already dead). If we assigned currentChannel only after
		// .subscribe() returned, a synchronous callback would operate on a stale
		// handle and could orphan this live channel — the exact leak class that
		// caused the incident. Assigning first guarantees the callback sees its own
		// channel.
		const channel = client.channel(CHANNEL_NAME).on(
			// biome-ignore lint/suspicious/noExplicitAny: postgres_changes payload type is not fully generic in older type stubs
			"postgres_changes" as any,
			{
				event: "INSERT",
				schema: "public",
				table: "outbox_jobs",
				filter: "status=eq.pending",
			},
			() => {
				logger.debug(
					"Realtime: new pending outbox_job detected, running immediate worker cycle",
				);
				onPendingJob();
			},
		);
		currentChannel = channel;
		channel.subscribe((status: string) => {
			// Ignore callbacks from a channel we have already replaced or torn down.
			if (currentChannel !== channel || disposed) {
				return;
			}
			if (status === "SUBSCRIBED") {
				// Debounced backoff reset: only zero the counter once the channel has
				// stayed healthy long enough that this isn't a SUBSCRIBED→ERROR flap.
				// A pure reset-on-SUBSCRIBED would let a flapping connection floor the
				// reconnect cadence at baseReconnectDelayMs forever.
				if (healthyResetTimer !== null) {
					clearTimer(healthyResetTimer);
				}
				healthyResetTimer = setTimer(() => {
					healthyResetTimer = null;
					reconnectAttempts = 0;
				}, healthyResetDelayMs);
				logger.info(
					"Realtime outbox job listener subscribed (postgres_changes on outbox_jobs)",
				);
			} else if (
				status === "CHANNEL_ERROR" ||
				status === "TIMED_OUT" ||
				status === "CLOSED"
			) {
				if (healthyResetTimer !== null) {
					clearTimer(healthyResetTimer);
					healthyResetTimer = null;
				}
				logger.warn("Realtime outbox job listener error/timeout", { status });
				captureMessage?.(`Realtime outbox job listener ${status}`, {
					status,
				});
				// Release the wedged channel and resubscribe with backoff so the
				// server-side subscription does not leak across reconnects.
				void removeCurrentChannel().finally(() => {
					scheduleReconnect();
				});
			}
		});
	};

	subscribe();

	return {
		stop: async () => {
			if (disposed) {
				return;
			}
			disposed = true;
			clearReconnectTimer();
			await removeCurrentChannel();
			try {
				await client.removeAllChannels();
			} catch (err) {
				logger.warn("Failed to remove all channels during shutdown", { err });
			}
			logger.info("Realtime job listener stopped");
		},
		getReconnectAttempts: () => reconnectAttempts,
	};
};
