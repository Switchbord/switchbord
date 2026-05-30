import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { requireSettingsAccess } from "@/lib/settings-auth";

/**
 * GET /api/qrcode — Generate a QR code PNG for a WhatsApp click-to-chat link.
 *
 * Query params:
 *   phone   (required) — Phone number in international format without + or spaces
 *   message (optional) — Pre-filled message text
 *   size    (optional) — Image size in px, default 300
 */
export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();

		// Suppress unused-variable warning — workspaceId confirms auth
		void workspaceId;

		const { searchParams } = new URL(request.url);
		const phone = searchParams.get("phone")?.trim();
		const message = searchParams.get("message")?.trim();
		const sizeParam = searchParams.get("size");
		const size = sizeParam ? Number.parseInt(sizeParam, 10) : 300;

		if (!phone) {
			return NextResponse.json({ error: "phone_required" }, { status: 400 });
		}

		// Validate phone: digits only, reasonable length
		const normalizedPhone = phone.replace(/[^0-9]/g, "");
		if (normalizedPhone.length < 7 || normalizedPhone.length > 15) {
			return NextResponse.json(
				{ error: "invalid_phone_format" },
				{ status: 400 },
			);
		}

		// Clamp size to reasonable bounds
		const clampedSize = Math.min(Math.max(size, 64), 1024);

		// Build wa.me link
		let waLink = `https://wa.me/${normalizedPhone}`;
		if (message) {
			waLink += `?text=${encodeURIComponent(message)}`;
		}

		// Generate QR code PNG buffer
		const qrBuffer = await QRCode.toBuffer(waLink, {
			type: "png",
			width: clampedSize,
			margin: 2,
			color: {
				dark: "#000000",
				light: "#ffffff",
			},
			errorCorrectionLevel: "M",
		});

		return new NextResponse(new Uint8Array(qrBuffer), {
			status: 200,
			headers: {
				"Content-Type": "image/png",
				"Cache-Control": "private, max-age=3600, stale-while-revalidate=86400",
				"Content-Disposition": `inline; filename="qr-whatsapp-${normalizedPhone}.png"`,
			},
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		captureException(error);
		return NextResponse.json(
			{ error: "qr_generation_failed" },
			{ status: 500 },
		);
	}
};
