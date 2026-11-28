import { beforeEach, describe, expect, it, vi } from "vitest";
import { BULK_CONTACT_IDS_MAX } from "@/lib/contacts-bulk-limits";

const requireContactManagementAccessMock = vi.hoisted(() => vi.fn());
const requireContactBulkDestructiveAccessMock = vi.hoisted(() => vi.fn());
const bulkTagContactsMock = vi.hoisted(() => vi.fn());
const bulkAddToSegmentMock = vi.hoisted(() => vi.fn());
const bulkDeleteContactsMock = vi.hoisted(() => vi.fn());
const bulkExportContactsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireContactManagementAccess: requireContactManagementAccessMock,
	requireContactBulkDestructiveAccess: requireContactBulkDestructiveAccessMock,
}));

vi.mock("@repo/database", () => ({
	bulkTagContacts: bulkTagContactsMock,
	bulkAddToSegment: bulkAddToSegmentMock,
	bulkDeleteContacts: bulkDeleteContactsMock,
	bulkExportContacts: bulkExportContactsMock,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: vi.fn(),
}));

const WORKSPACE_ID = "2f3a4b5c-6d7e-4f8a-9b0c-1d2e3f4a5b6c";
const SEGMENT_ID = "3a4b5c6d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const contactIds = (count: number) =>
	Array.from(
		{ length: count },
		(_, index) => `4b5c6d7e-8f9a-4b0c-9d2e-${String(index).padStart(12, "0")}`,
	);

const post = async (body: unknown) => {
	const { POST } = await import("./route");
	return POST(
		new Request("http://test.local/api/contacts/bulk", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
};

describe("POST /api/contacts/bulk", () => {
	beforeEach(() => {
		for (const mock of [
			requireContactManagementAccessMock,
			requireContactBulkDestructiveAccessMock,
			bulkTagContactsMock,
			bulkAddToSegmentMock,
			bulkDeleteContactsMock,
			bulkExportContactsMock,
		]) {
			mock.mockReset();
		}
		requireContactManagementAccessMock.mockResolvedValue({
			workspaceId: WORKSPACE_ID,
		});
		requireContactBulkDestructiveAccessMock.mockResolvedValue({
			workspaceId: WORKSPACE_ID,
		});
	});

	it.each([
		"segment",
		"delete",
		"export",
		"tag",
	] as const)("%s: more than BULK_CONTACT_IDS_MAX ids is a 400 and touches nothing", async (action) => {
		const response = await post({
			action,
			contactIds: contactIds(BULK_CONTACT_IDS_MAX + 1),
			segmentId: SEGMENT_ID,
			tagIds: [SEGMENT_ID],
		});

		expect(response.status).toBe(400);
		const body = (await response.json()) as {
			error: string;
			issues: Array<{ path: unknown[]; message: string }>;
		};
		expect(body.error).toBe("validation_error");
		expect(body.issues[0]?.path).toEqual(["contactIds"]);
		expect(body.issues[0]?.message).toBe(
			`At most ${BULK_CONTACT_IDS_MAX} contacts per bulk action`,
		);
		expect(bulkTagContactsMock).not.toHaveBeenCalled();
		expect(bulkAddToSegmentMock).not.toHaveBeenCalled();
		expect(bulkDeleteContactsMock).not.toHaveBeenCalled();
		expect(bulkExportContactsMock).not.toHaveBeenCalled();
	});

	it("accepts exactly BULK_CONTACT_IDS_MAX ids", async () => {
		bulkAddToSegmentMock.mockResolvedValue({
			contactsAdded: BULK_CONTACT_IDS_MAX,
		});

		const response = await post({
			action: "segment",
			contactIds: contactIds(BULK_CONTACT_IDS_MAX),
			segmentId: SEGMENT_ID,
		});

		expect(response.status).toBe(200);
		expect(bulkAddToSegmentMock).toHaveBeenCalledWith(
			WORKSPACE_ID,
			contactIds(BULK_CONTACT_IDS_MAX),
			SEGMENT_ID,
		);
	});

	it("export says in its headers whether the CSV was truncated", async () => {
		bulkExportContactsMock.mockResolvedValue({
			csv: "id,name\nrow",
			rowCount: 10_000,
			truncated: true,
		});

		const response = await post({ action: "export" });

		expect(response.status).toBe(200);
		expect(bulkExportContactsMock).toHaveBeenCalledWith(
			WORKSPACE_ID,
			undefined,
		);
		expect(response.headers.get("Content-Type")).toBe("text/csv");
		expect(response.headers.get("X-Export-Truncated")).toBe("true");
		expect(response.headers.get("X-Export-Row-Count")).toBe("10000");
		expect(await response.text()).toBe("id,name\nrow");
	});

	it("a complete export says it is not truncated", async () => {
		bulkExportContactsMock.mockResolvedValue({
			csv: "id,name",
			rowCount: 0,
			truncated: false,
		});

		const response = await post({ action: "export" });

		expect(response.headers.get("X-Export-Truncated")).toBe("false");
		expect(response.headers.get("X-Export-Row-Count")).toBe("0");
	});

	it("a segment action that failed part-way reports how many contacts are in the segment", async () => {
		bulkAddToSegmentMock.mockRejectedValue(
			Object.assign(new Error("bulkAddToSegment update: update failed"), {
				contactsAdded: 37,
			}),
		);

		const response = await post({
			action: "segment",
			contactIds: contactIds(100),
			segmentId: SEGMENT_ID,
		});

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			error: "bulk_request_failed",
			detail: "bulkAddToSegment update: update failed",
			contactsAdded: 37,
		});
	});

	it("other failures carry no applied count", async () => {
		bulkDeleteContactsMock.mockRejectedValue(new Error("db down"));

		const response = await post({
			action: "delete",
			contactIds: contactIds(2),
		});

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			error: "bulk_request_failed",
			detail: "db down",
		});
	});
});
