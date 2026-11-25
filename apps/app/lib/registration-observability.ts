import { captureException } from "@repo/observability/error";
import type { PhoneRegistrationSource } from "./meta-phone-registration";

/** Never pass provider/transport exceptions as a cause or telemetry context. */
export const captureRegistrationFailure = (
	stage: string,
	source: PhoneRegistrationSource,
) =>
	captureException(new Error(`meta_phone_registration_${stage}_failed`), {
		area: "meta_phone_registration",
		stage,
		source,
	});
