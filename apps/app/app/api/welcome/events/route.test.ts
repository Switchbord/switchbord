import { beforeEach, expect, it, vi } from "vitest";

const insert = vi.hoisted(() => vi.fn());
const from = vi.hoisted(() => vi.fn(() => ({ insert })));
vi.mock("@repo/database", () => ({ createAdminClient: () => ({ from }) }));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: async () => ({
		workspaceId: "ws",
		userId: "user",
	}),
}));

import { POST } from "./route";

const post = (step_name: string) =>
	POST(
		new Request("http://localhost/api/welcome/events", {
			method: "POST",
			body: JSON.stringify({ step_name }),
		}),
	);

beforeEach(() => {
	vi.clearAllMocks();
	insert.mockResolvedValue({ error: null });
});

it.each([
	"phone_registration_attempt",
	"phone_registered",
])("never accepts the server-reserved event %s from the browser", async (event) => {
	const response = await post(event);
	expect(response.status).toBe(400);
	expect(from).not.toHaveBeenCalled();
});

it("still records a supported wizard milestone as onboarding telemetry", async () => {
	expect((await post("welcome_completed")).status).toBe(200);
	expect(from).toHaveBeenCalledWith("onboarding_events");
	expect(insert).toHaveBeenCalledWith({
		workspace_id: "ws",
		user_id: "user",
		step_name: "welcome_completed",
		metadata: {},
	});
});
