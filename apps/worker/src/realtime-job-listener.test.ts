import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type RealtimeJobListenerOptions,
	startRealtimeJobListener,
} from "./realtime-job-listener";

/**
 * BORD-835: verify the listener self-heals (releases the wedged channel and
 * resubscribes) instead of leaking server-side subscriptions across reconnects.
 */

interface FakeChannel {
	readonly name: string;
	on: ReturnType<typeof vi.fn>;
	subscribe: ReturnType<typeof vi.fn>;
	_emit: (status: string) => void;
	_fire: () => void;
}

const makeFakeClient = () => {
	const channels: FakeChannel[] = [];
	const removed: FakeChannel[] = [];
	let pendingCallback: (() => void) | null = null;

	const client = {
		channel: vi.fn((name: string) => {
			let statusCb: (status: string) => void = () => {};
			const ch: FakeChannel = {
				name,
				on: vi.fn((_evt: unknown, _filter: unknown, cb: () => void) => {
					pendingCallback = cb;
					return ch;
				}),
				subscribe: vi.fn((cb: (status: string) => void) => {
					statusCb = cb;
					return ch;
				}),
				_emit: (status: string) => statusCb(status),
				_fire: () => pendingCallback?.(),
			};
			channels.push(ch);
			return ch as unknown;
		}),
		removeChannel: vi.fn((ch: FakeChannel) => {
			removed.push(ch);
			return Promise.resolve("ok");
		}),
		removeAllChannels: vi.fn(() => Promise.resolve([])),
	};

	return { client, channels, removed };
};

const makeManualTimer = () => {
	const queue: Array<{ id: number; cb: () => void; ms: number }> = [];
	let nextId = 1;
	const setTimer = (cb: () => void, ms: number) => {
		const id = nextId++;
		queue.push({ id, cb, ms });
		return id as unknown as ReturnType<typeof setTimeout>;
	};
	const clearTimer = vi.fn((handle: ReturnType<typeof setTimeout>) => {
		const idx = queue.findIndex((t) => t.id === (handle as unknown as number));
		if (idx !== -1) {
			queue.splice(idx, 1);
		}
	});
	const flush = async () => {
		// Let any pending removeChannel().finally() microtasks settle so the
		// reconnect timer has actually been scheduled before we drain it.
		await Promise.resolve();
		await Promise.resolve();
		const pending = queue.splice(0, queue.length);
		for (const { cb } of pending) {
			cb();
		}
		// allow the async removeChannel().finally chains from the reconnect to settle
		await Promise.resolve();
		await Promise.resolve();
	};
	return { setTimer, clearTimer, flush, queue };
};

const baseOptions = (
	overrides: Partial<RealtimeJobListenerOptions>,
): RealtimeJobListenerOptions => ({
	onPendingJob: vi.fn(),
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	...overrides,
});

describe("startRealtimeJobListener (BORD-835 self-heal)", () => {
	let fake: ReturnType<typeof makeFakeClient>;
	let timer: ReturnType<typeof makeManualTimer>;

	beforeEach(() => {
		fake = makeFakeClient();
		timer = makeManualTimer();
	});

	const start = (overrides: Partial<RealtimeJobListenerOptions> = {}) =>
		startRealtimeJobListener(
			baseOptions({
				createClient: () => fake.client as never,
				setTimer: timer.setTimer,
				clearTimer: timer.clearTimer,
				baseReconnectDelayMs: 10,
				maxReconnectDelayMs: 100,
				healthyResetDelayMs: 50,
				...overrides,
			}),
		);

	it("subscribes once on start", () => {
		start();
		expect(fake.client.channel).toHaveBeenCalledTimes(1);
		expect(fake.channels[0].subscribe).toHaveBeenCalledTimes(1);
	});

	it("fires onPendingJob when a pending row INSERT is observed", () => {
		const onPendingJob = vi.fn();
		start({ onPendingJob });
		fake.channels[0]._emit("SUBSCRIBED");
		fake.channels[0]._fire();
		expect(onPendingJob).toHaveBeenCalledTimes(1);
	});

	it("removes the wedged channel and resubscribes on CHANNEL_ERROR", async () => {
		start();
		fake.channels[0]._emit("CHANNEL_ERROR");
		// teardown of the wedged channel must happen before reconnect fires
		await Promise.resolve();
		await Promise.resolve();
		expect(fake.client.removeChannel).toHaveBeenCalledWith(fake.channels[0]);
		// reconnect is scheduled (not immediate) — flush the backoff timer
		await timer.flush();
		expect(fake.client.channel).toHaveBeenCalledTimes(2);
		expect(fake.channels[1].subscribe).toHaveBeenCalled();
	});

	it("also self-heals on TIMED_OUT and CLOSED", async () => {
		start();
		fake.channels[0]._emit("TIMED_OUT");
		await timer.flush();
		expect(fake.channels.length).toBe(2);
		fake.channels[1]._emit("CLOSED");
		await timer.flush();
		expect(fake.channels.length).toBe(3);
	});

	it("uses exponential backoff and resets it (debounced) after a healthy SUBSCRIBED", async () => {
		const handle = start();
		fake.channels[0]._emit("CHANNEL_ERROR");
		await timer.flush();
		expect(handle.getReconnectAttempts()).toBe(1);
		fake.channels[1]._emit("CHANNEL_ERROR");
		await timer.flush();
		expect(handle.getReconnectAttempts()).toBe(2);
		// A healthy subscribe does NOT reset the counter immediately — the reset is
		// debounced behind healthyResetDelayMs so a SUBSCRIBED→ERROR flap can't floor
		// the backoff cadence.
		fake.channels[2]._emit("SUBSCRIBED");
		expect(handle.getReconnectAttempts()).toBe(2);
		// once the healthy-reset timer fires, the counter returns to zero
		await timer.flush();
		expect(handle.getReconnectAttempts()).toBe(0);
	});

	it("does not reset backoff if the channel flaps before the healthy window elapses", async () => {
		const handle = start();
		fake.channels[0]._emit("CHANNEL_ERROR");
		await timer.flush();
		expect(handle.getReconnectAttempts()).toBe(1);
		// SUBSCRIBED arms the debounced reset, but a CHANNEL_ERROR before the window
		// elapses cancels it — the counter keeps climbing instead of flooring at base.
		fake.channels[1]._emit("SUBSCRIBED");
		fake.channels[1]._emit("CHANNEL_ERROR");
		await timer.flush();
		expect(handle.getReconnectAttempts()).toBe(2);
	});

	it("does not resubscribe after stop()", async () => {
		const handle = start();
		await handle.stop();
		expect(fake.client.removeAllChannels).toHaveBeenCalledTimes(1);
		const channelsBefore = fake.client.channel.mock.calls.length;
		// a late status callback after dispose must not spawn a new channel
		fake.channels[0]._emit("CHANNEL_ERROR");
		await timer.flush();
		expect(fake.client.channel.mock.calls.length).toBe(channelsBefore);
	});

	it("captures a breadcrumb for each error state", () => {
		const captureMessage = vi.fn();
		start({ captureMessage });
		fake.channels[0]._emit("CHANNEL_ERROR");
		expect(captureMessage).toHaveBeenCalledWith(
			"Realtime outbox job listener CHANNEL_ERROR",
			{ status: "CHANNEL_ERROR" },
		);
	});

	it("collapses rapid repeated errors from the same channel into one reconnect", async () => {
		start();
		// Three errors arrive from the same wedged channel before any reconnect.
		fake.channels[0]._emit("CHANNEL_ERROR");
		fake.channels[0]._emit("CHANNEL_ERROR");
		fake.channels[0]._emit("CHANNEL_ERROR");
		await timer.flush();
		// Exactly one new channel is created, not three — no subscription leak.
		expect(fake.client.channel).toHaveBeenCalledTimes(2);
	});

	it("ignores a synchronous status callback fired during .subscribe()", () => {
		// Simulate realtime-js invoking the status callback synchronously inside
		// .subscribe() (possible for terminal states on an already-dead socket).
		// currentChannel must already point at this channel so the callback is not
		// dropped and does not orphan a live channel.
		const onPendingJob = vi.fn();
		// Build a client whose subscribe() calls back synchronously with SUBSCRIBED.
		const channels: Array<{ name: string }> = [];
		const syncClient = {
			channel: vi.fn((name: string) => {
				const ch = {
					name,
					on: vi.fn(() => ch),
					subscribe: vi.fn((cb: (s: string) => void) => {
						cb("SUBSCRIBED"); // synchronous
						return ch;
					}),
				};
				channels.push(ch);
				return ch;
			}),
			removeChannel: vi.fn(() => Promise.resolve("ok")),
			removeAllChannels: vi.fn(() => Promise.resolve([])),
		};
		expect(() =>
			startRealtimeJobListener(
				baseOptions({
					onPendingJob,
					createClient: () => syncClient as never,
					setTimer: timer.setTimer,
					clearTimer: timer.clearTimer,
				}),
			),
		).not.toThrow();
		// Only one channel was ever created — the synchronous SUBSCRIBED did not
		// trigger a teardown/resubscribe loop.
		expect(syncClient.channel).toHaveBeenCalledTimes(1);
	});
});
