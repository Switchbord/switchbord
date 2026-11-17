import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const resolveChannelAccessTokenMock = vi.hoisted(() => vi.fn());
const uploadIncomingMediaMock = vi.hoisted(() => vi.fn());
const resolveProviderApiVersionMock = vi.hoisted(() => vi.fn());
const downloadFileMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	resolveChannelAccessToken: resolveChannelAccessTokenMock,
	uploadIncomingMedia: uploadIncomingMediaMock,
}));

vi.mock("@repo/whatsapp", () => ({
	resolveProviderApiVersion: resolveProviderApiVersionMock,
}));

vi.mock("@repo/storage", () => ({
	downloadFile: downloadFileMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

import { GET } from "./route";

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";

// Minimal supabase query-builder fake. `select().eq().eq().maybeSingle()`
// resolves the loaded row; `update().eq().eq()` resolves a thenable write.
const createAdmin = (options: {
	row: Record<string, unknown> | null;
	onUpdate?: (values: Record<string, unknown>) => void;
}) => {
	const updateBuilder = (values: Record<string, unknown>) => {
		options.onUpdate?.(values);
		const builder = {
			eq: vi.fn(() => builder),
			// biome-ignore lint/suspicious/noThenProperty: supabase query builder is thenable
			then: (resolve: (v: { error: null }) => unknown) =>
				resolve({ error: null }),
		};
		return builder;
	};
	const selectBuilder = {
		select: vi.fn(() => selectBuilder),
		eq: vi.fn(() => selectBuilder),
		maybeSingle: vi.fn(async () => ({ data: options.row, error: null })),
	};
	return {
		from: vi.fn(() => ({
			...selectBuilder,
			update: vi.fn((values: Record<string, unknown>) => updateBuilder(values)),
		})),
	};
};

const makeRequest = () =>
	new Request(
		`http://localhost/api/inbox/messages/${MESSAGE_ID}/template-header-image`,
	);

const context = {
	params: Promise.resolve({ messageId: MESSAGE_ID }),
};

describe("GET template-header-image (durable cache)", () => {
	beforeEach(() => {
		authMock.mockReset();
		createAdminClientMock.mockReset();
		resolveAccessMock.mockReset();
		resolveChannelAccessTokenMock.mockReset();
		uploadIncomingMediaMock.mockReset();
		resolveProviderApiVersionMock.mockReset();
		downloadFileMock.mockReset();

		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "op@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		resolveProviderApiVersionMock.mockReturnValue("v21.0");
		resolveChannelAccessTokenMock.mockResolvedValue("token-abc");
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("CACHE HIT (media_s3_key set): serves from the object store and NEVER calls Facebook", async () => {
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockRejectedValue(new Error("fetch should not be called on cache hit"));
		downloadFileMock.mockResolvedValue(Buffer.from("cached-bytes"));

		createAdminClientMock.mockReturnValue(
			createAdmin({
				row: {
					id: MESSAGE_ID,
					workspace_id: "ws-1",
					channel_id: "ch-1",
					direction: "outbound",
					send_mode: "template",
					payload: { imageMediaId: "meta-123" },
					media_url: "https://cdn.example.com/message-media/ws-1/x.jpg",
					media_s3_key: "message-media/ws-1/x.jpg",
					media_mime_type: "image/png",
				},
			}),
		);

		const response = await GET(makeRequest(), context);

		expect(response.status).toBe(200);
		expect(response.headers.get("X-Cache")).toBe("hit-store");
		expect(response.headers.get("Content-Type")).toBe("image/png");
		expect(downloadFileMock).toHaveBeenCalledWith(
			"message-media",
			"ws-1/x.jpg",
		);
		// Provable: no Facebook Graph fetch, no token resolution, no re-upload.
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(resolveChannelAccessTokenMock).not.toHaveBeenCalled();
		expect(uploadIncomingMediaMock).not.toHaveBeenCalled();
	});

	it("CACHE HIT (media_url set, non-proxy): 307-redirects to the store URL without touching Facebook", async () => {
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockRejectedValue(new Error("fetch should not be called on cache hit"));

		createAdminClientMock.mockReturnValue(
			createAdmin({
				row: {
					id: MESSAGE_ID,
					workspace_id: "ws-1",
					channel_id: "ch-1",
					direction: "outbound",
					send_mode: "template",
					payload: { imageMediaId: "meta-123" },
					media_url: "https://cdn.example.com/message-media/ws-1/x.jpg",
					media_s3_key: null,
					media_mime_type: null,
				},
			}),
		);

		const response = await GET(makeRequest(), context);

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toBe(
			"https://cdn.example.com/message-media/ws-1/x.jpg",
		);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(downloadFileMock).not.toHaveBeenCalled();
	});

	it("does NOT treat the proxy self-URL as a cache hit (falls through to Facebook + caches)", async () => {
		const updates: Record<string, unknown>[] = [];
		createAdminClientMock.mockReturnValue(
			createAdmin({
				row: {
					id: MESSAGE_ID,
					workspace_id: "ws-1",
					channel_id: "ch-1",
					direction: "outbound",
					send_mode: "template",
					payload: { imageMediaId: "meta-123" },
					// The SSR fallback proxy URL — must NOT short-circuit.
					media_url: `/api/inbox/messages/${MESSAGE_ID}/template-header-image`,
					media_s3_key: null,
					media_mime_type: null,
				},
				onUpdate: (v) => updates.push(v),
			}),
		);

		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						url: "https://lookaside.fb.com/asset.jpg",
						mime_type: "image/jpeg",
					}),
					{ status: 200 },
				),
			)
			.mockResolvedValueOnce(
				new Response(Buffer.from("fb-bytes"), { status: 200 }),
			);

		uploadIncomingMediaMock.mockResolvedValue({
			bucket: "message-media",
			s3Key: "ws-1/2026-07-08/msg-abc.jpg",
			publicUrl:
				"https://cdn.example.com/message-media/ws-1/2026-07-08/msg-abc.jpg",
		});

		const response = await GET(makeRequest(), context);

		expect(response.status).toBe(200);
		expect(response.headers.get("X-Cache")).toBe("miss-store");
		// Facebook WAS hit exactly twice (metadata + binary) because the proxy
		// self-URL is not a durable cache.
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(uploadIncomingMediaMock).toHaveBeenCalledTimes(1);
	});

	it("CACHE MISS: downloads from Facebook, uploads to the store, and writes back media_url/media_s3_key/media_mime_type", async () => {
		const updates: Record<string, unknown>[] = [];
		createAdminClientMock.mockReturnValue(
			createAdmin({
				row: {
					id: MESSAGE_ID,
					workspace_id: "ws-1",
					channel_id: "ch-1",
					direction: "outbound",
					send_mode: "template",
					payload: { imageMediaId: "meta-123" },
					media_url: null,
					media_s3_key: null,
					media_mime_type: null,
				},
				onUpdate: (v) => updates.push(v),
			}),
		);

		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						url: "https://lookaside.fb.com/asset.jpg",
						mime_type: "image/jpeg",
					}),
					{ status: 200 },
				),
			)
			.mockResolvedValueOnce(
				new Response(Buffer.from("fb-bytes"), { status: 200 }),
			);

		uploadIncomingMediaMock.mockResolvedValue({
			bucket: "message-media",
			s3Key: "ws-1/2026-07-08/msg-abc.jpg",
			publicUrl:
				"https://cdn.example.com/message-media/ws-1/2026-07-08/msg-abc.jpg",
		});

		const response = await GET(makeRequest(), context);

		expect(response.status).toBe(200);
		expect(response.headers.get("X-Cache")).toBe("miss-store");
		expect(fetchSpy).toHaveBeenCalledTimes(2);

		// Uploaded the buffered binary to our store.
		expect(uploadIncomingMediaMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				messageId: MESSAGE_ID,
				mimeType: "image/jpeg",
				buffer: expect.any(Buffer),
			}),
		);

		// Wrote the store URL + canonical "<bucket>/<key>" back onto the row.
		expect(updates).toHaveLength(1);
		expect(updates[0]).toMatchObject({
			media_url:
				"https://cdn.example.com/message-media/ws-1/2026-07-08/msg-abc.jpg",
			media_s3_key: "message-media/ws-1/2026-07-08/msg-abc.jpg",
			media_mime_type: "image/jpeg",
		});
	});

	it("returns 401 when unauthenticated", async () => {
		authMock.mockResolvedValue({ userId: null });
		createAdminClientMock.mockReturnValue(createAdmin({ row: null }));
		const response = await GET(makeRequest(), context);
		expect(response.status).toBe(401);
	});

	it("when Meta token is missing, falls back to the approved template header_handle sample and caches it", async () => {
		resolveChannelAccessTokenMock.mockResolvedValue(null);
		const updates: Record<string, unknown>[] = [];
		const messageRow = {
			id: MESSAGE_ID,
			workspace_id: "ws-1",
			channel_id: "ch-1",
			direction: "outbound",
			send_mode: "template",
			template_name: "gbv_quote_recovery_small_party_resort_couples_v2",
			payload: {
				imageMediaId: "meta-123",
				templateLocale: "it",
				templateVersionId: "tv-1",
			},
			media_url: null,
			media_s3_key: null,
			media_mime_type: null,
		};
		const fromMock = vi.fn((table: string) => {
			if (table === "template_versions") {
				const builder = {
					select: vi.fn(() => builder),
					eq: vi.fn(() => builder),
					maybeSingle: vi.fn(async () => ({
						data: {
							status: "approved",
							components: [
								{
									type: "HEADER",
									format: "IMAGE",
									example: {
										header_handle: [
											"https://scontent.whatsapp.net/v/sample-header.jpg",
										],
									},
								},
							],
						},
						error: null,
					})),
				};
				return builder;
			}
			// messages table
			const updateBuilder = (values: Record<string, unknown>) => {
				updates.push(values);
				const builder = {
					eq: vi.fn(() => builder),
					// biome-ignore lint/suspicious/noThenProperty: supabase query builder is thenable
					then: (resolve: (v: { error: null }) => unknown) =>
						resolve({ error: null }),
				};
				return builder;
			};
			const selectBuilder = {
				select: vi.fn(() => selectBuilder),
				eq: vi.fn(() => selectBuilder),
				maybeSingle: vi.fn(async () => ({ data: messageRow, error: null })),
			};
			return {
				...selectBuilder,
				update: vi.fn((values: Record<string, unknown>) =>
					updateBuilder(values),
				),
			};
		});
		createAdminClientMock.mockReturnValue({ from: fromMock });

		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
			new Response(Buffer.from("sample-bytes"), {
				status: 200,
				headers: { "content-type": "image/jpeg" },
			}),
		);

		uploadIncomingMediaMock.mockResolvedValue({
			bucket: "message-media",
			s3Key: "ws-1/2026-07-22/sample.jpg",
			publicUrl:
				"https://cdn.example.com/message-media/ws-1/2026-07-22/sample.jpg",
		});

		const response = await GET(makeRequest(), context);

		expect(response.status).toBe(200);
		expect(response.headers.get("X-Cache")).toBe("miss-template-sample");
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(uploadIncomingMediaMock).toHaveBeenCalledTimes(1);
		expect(updates[0]).toMatchObject({
			media_type: "image",
			media_s3_key: "message-media/ws-1/2026-07-22/sample.jpg",
		});
	});

	it("when Graph media metadata returns 400, falls back to durable headerImageUrl", async () => {
		const updates: Record<string, unknown>[] = [];
		createAdminClientMock.mockReturnValue(
			createAdmin({
				row: {
					id: MESSAGE_ID,
					workspace_id: "ws-1",
					channel_id: "ch-1",
					direction: "outbound",
					send_mode: "template",
					template_name: "tpl",
					payload: {
						imageMediaId: "dead-meta-id",
						headerImageUrl:
							"https://cdn.example.com/workspace-assets/ws-1/hero.jpeg",
					},
					media_url: null,
					media_s3_key: null,
					media_mime_type: null,
				},
				onUpdate: (v) => updates.push(v),
			}),
		);

		// First Graph metadata call fails; then durable URL is fetched.
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("graph.facebook.com")) {
					return new Response(
						JSON.stringify({
							error: { code: 100, error_subcode: 33, message: "gone" },
						}),
						{ status: 400 },
					);
				}
				if (url.includes("workspace-assets")) {
					return new Response(Buffer.from("asset-bytes"), {
						status: 200,
						headers: { "content-type": "image/jpeg" },
					});
				}
				throw new Error(`unexpected fetch ${url}`);
			});

		uploadIncomingMediaMock.mockResolvedValue({
			bucket: "message-media",
			s3Key: "ws-1/asset.jpg",
			publicUrl: "https://cdn.example.com/message-media/ws-1/asset.jpg",
		});

		const response = await GET(makeRequest(), context);
		expect(response.status).toBe(200);
		// headerImageUrl path is tried BEFORE Graph now — mark accordingly.
		expect(
			["miss-durable-url", "miss-store"].includes(
				response.headers.get("X-Cache") ?? "",
			),
		).toBe(true);
		expect(uploadIncomingMediaMock).toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalled();
		expect(updates.length).toBeGreaterThan(0);
	});

	describe("Graph media lookup failures (BORD-1125)", () => {
		// Only a Meta media id: no stored object, no durable URL, no sample.
		const mediaIdOnlyRow = (overrides: Record<string, unknown> = {}) => ({
			id: MESSAGE_ID,
			workspace_id: "ws-1",
			channel_id: "ch-1",
			direction: "outbound",
			send_mode: "template",
			payload: { imageMediaId: "expired-meta-id" },
			media_url: null,
			media_s3_key: null,
			media_mime_type: null,
			...overrides,
		});

		const graphError = (status: number, code: number, subcode?: number) =>
			new Response(
				JSON.stringify({
					error: { code, error_subcode: subcode, message: "graph error" },
				}),
				{ status, headers: { "content-type": "application/json" } },
			);

		const metadataWarnings = (warn: { mock: { calls: unknown[][] } }) =>
			warn.mock.calls
				.map((args) => args.map(String).join(" "))
				.filter((line) => line.includes("meta media metadata"));

		it.each([
			400, 404,
		])("Graph %i for the media id: cacheable 404 template_header_media_unavailable", async (status) => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({ row: mediaIdOnlyRow() }),
			);
			const fetchSpy = vi
				.spyOn(globalThis, "fetch")
				.mockResolvedValueOnce(graphError(status, 100, 33));

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(404);
			expect(await response.json()).toEqual({
				error: "template_header_media_unavailable",
			});
			expect(response.headers.get("Cache-Control")).toBe(
				"private, max-age=86400",
			);
			expect(fetchSpy).toHaveBeenCalledTimes(1);
			// One concise line with the Graph status; no token, no Graph URL.
			const lines = metadataWarnings(warn);
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain(`HTTP ${status}`);
			expect(lines[0]).not.toContain("token-abc");
			expect(lines[0]).not.toContain("graph.facebook.com");
		});

		it("Graph 500 keeps the uncached 502", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({ row: mediaIdOnlyRow() }),
			);
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(graphError(500, 2));

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(502);
			expect(await response.json()).toEqual({
				error: "meta_media_metadata_failed",
			});
			expect(response.headers.get("Cache-Control") ?? "").not.toContain(
				"max-age=86400",
			);
			expect(metadataWarnings(warn)[0]).toContain("HTTP 500");
		});

		it("Graph 410 for the media id: cacheable 404", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({ row: mediaIdOnlyRow() }),
			);
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(graphError(410, 100));

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(404);
			expect(response.headers.get("Cache-Control")).toBe(
				"private, max-age=86400",
			);
		});

		// Allow-list (review N1): only 404/410 or 400+code 100 count as gone.
		it.each([
			["throttled (429, code 4)", 429, 4, false],
			["rate-limited (400, code 4)", 400, 4, false],
			["token rejected (401, code 190)", 401, 190, false],
			["token rejected (400, code 190)", 400, 190, false],
			["permission denied (403, code 10)", 403, 10, false],
			["unknown error (400, code 1)", 400, 1, false],
			["service error (400, code 2)", 400, 2, false],
			["code 100 flagged transient (400)", 400, 100, true],
			["not-found flagged transient (404)", 404, 100, true],
			["policy block (400, code 368)", 400, 368, false],
		])("Graph %s keeps the retryable 502", async (_label, status, code, transient) => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({ row: mediaIdOnlyRow() }),
			);
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						error: { code, message: "graph error", is_transient: transient },
					}),
					{ status, headers: { "content-type": "application/json" } },
				),
			);

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(502);
			expect(response.headers.get("Cache-Control") ?? "").not.toContain(
				"max-age=86400",
			);
		});

		it("Graph network error keeps the 502", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({ row: mediaIdOnlyRow() }),
			);
			vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
				new TypeError("fetch failed"),
			);

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(502);
		});

		it("Graph timeout keeps the 504 upstream-timeout answer", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({ row: mediaIdOnlyRow() }),
			);
			vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
				Object.assign(new Error("The operation was aborted due to timeout"), {
					name: "TimeoutError",
				}),
			);

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(504);
			expect(await response.json()).toEqual({
				error: "meta_media_upstream_timeout",
			});
			expect(response.headers.get("Cache-Control")).toBe("private, max-age=30");
		});

		it("Graph 400 after a failed stored-object read keeps the uncached 502", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			downloadFileMock.mockRejectedValue(new Error("store unavailable"));
			createAdminClientMock.mockReturnValue(
				createAdmin({
					row: mediaIdOnlyRow({ media_s3_key: "message-media/ws-1/x.jpg" }),
				}),
			);
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
				graphError(400, 100, 33),
			);

			const response = await GET(makeRequest(), context);

			expect(downloadFileMock).toHaveBeenCalledTimes(1);
			expect(response.status).toBe(502);
		});

		it("Graph 400 with an approved template sample still serves the sample", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const base = createAdmin({
				row: mediaIdOnlyRow({
					payload: {
						imageMediaId: "expired-meta-id",
						templateVersionId: "tv-1",
					},
				}),
			});
			const sampleVersion = {
				status: "approved",
				components: [
					{
						type: "HEADER",
						format: "IMAGE",
						example: {
							header_handle: [
								"https://scontent.whatsapp.net/v/sample-header.jpg",
							],
						},
					},
				],
			};
			createAdminClientMock.mockReturnValue({
				from: vi.fn((table: string) => {
					// Everything else is the messages row (load + cache write-back).
					if (table !== "template_versions") return base.from();
					const builder = {
						select: vi.fn(() => builder),
						eq: vi.fn(() => builder),
						maybeSingle: vi.fn(async () => ({
							data: sampleVersion,
							error: null,
						})),
					};
					return builder;
				}),
			});
			uploadIncomingMediaMock.mockResolvedValue({
				bucket: "message-media",
				s3Key: "ws-1/sample.jpg",
				publicUrl: "https://cdn.example.com/message-media/ws-1/sample.jpg",
			});
			vi.spyOn(globalThis, "fetch").mockImplementation(
				async (input: RequestInfo | URL) => {
					const url = String(input);
					if (url.includes("graph.facebook.com")) {
						return graphError(400, 100, 33);
					}
					if (url.includes("sample-header.jpg")) {
						return new Response(Buffer.from("sample-bytes"), {
							status: 200,
							headers: { "content-type": "image/jpeg" },
						});
					}
					throw new Error(`unexpected fetch ${url}`);
				},
			);

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(200);
			expect(response.headers.get("X-Cache")).toBe("miss-template-sample");
		});

		it("Graph 400 with a non-JSON body keeps the uncached 502", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({ row: mediaIdOnlyRow() }),
			);
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
				new Response("<html>bad gateway</html>", {
					status: 400,
					headers: { "content-type": "text/html" },
				}),
			);

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(502);
			expect(response.headers.get("Cache-Control") ?? "").not.toContain(
				"max-age=86400",
			);
		});

		it("Graph says gone but the durable headerImageUrl fetch failed: uncached 502", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			createAdminClientMock.mockReturnValue(
				createAdmin({
					row: mediaIdOnlyRow({
						payload: {
							imageMediaId: "expired-meta-id",
							headerImageUrl: "https://cdn.example.com/assets/ws-1/header.jpg",
						},
					}),
				}),
			);
			vi.spyOn(globalThis, "fetch").mockImplementation(
				async (input: RequestInfo | URL) => {
					const url = String(input);
					if (url.includes("graph.facebook.com")) {
						return graphError(400, 100, 33);
					}
					if (url.includes("cdn.example.com")) {
						return new Response("unavailable", { status: 503 });
					}
					throw new Error(`unexpected fetch ${url}`);
				},
			);

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(502);
			expect(response.headers.get("Cache-Control") ?? "").not.toContain(
				"max-age=86400",
			);
		});

		it("Graph says gone but the template sample fetch failed: uncached 502", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const base = createAdmin({
				row: mediaIdOnlyRow({
					payload: {
						imageMediaId: "expired-meta-id",
						templateVersionId: "tv-1",
					},
				}),
			});
			createAdminClientMock.mockReturnValue({
				from: vi.fn((table: string) => {
					if (table !== "template_versions") return base.from();
					const builder = {
						select: vi.fn(() => builder),
						eq: vi.fn(() => builder),
						maybeSingle: vi.fn(async () => ({
							data: {
								status: "approved",
								components: [
									{
										type: "HEADER",
										format: "IMAGE",
										example: {
											header_handle: [
												"https://scontent.whatsapp.net/v/sample-header.jpg",
											],
										},
									},
								],
							},
							error: null,
						})),
					};
					return builder;
				}),
			});
			vi.spyOn(globalThis, "fetch").mockImplementation(
				async (input: RequestInfo | URL) => {
					const url = String(input);
					if (url.includes("graph.facebook.com")) {
						return graphError(400, 100, 33);
					}
					if (url.includes("sample-header.jpg")) {
						return new Response("expired", { status: 403 });
					}
					throw new Error(`unexpected fetch ${url}`);
				},
			);

			const response = await GET(makeRequest(), context);

			expect(response.status).toBe(502);
			expect(response.headers.get("Cache-Control") ?? "").not.toContain(
				"max-age=86400",
			);
		});
	});
});
