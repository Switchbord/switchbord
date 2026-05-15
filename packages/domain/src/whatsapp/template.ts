/**
 * WhatsApp Template Builder — domain types.
 *
 * Source of truth: Meta message_templates payload conventions. Historical planning notes are not shipped in the public repo.
 * Graph API baseline: v25.0. These types mirror Meta's message_templates payload.
 *
 * NB: the Switchbord DB `Template` row uses a smaller legacy shape (lowercase
 * category/status). `WaTemplate` is the richer builder-side model and is
 * serialized into / hydrated from the `templates.components` jsonb column plus
 * scalar columns.
 */

export type TemplateCategory = "AUTHENTICATION" | "UTILITY" | "MARKETING";

export type TemplateStatus =
	| "APPROVED"
	| "PENDING"
	| "REJECTED"
	| "PAUSED"
	| "DISABLED"
	| "IN_APPEAL"
	| "PENDING_DELETION"
	| "DELETED";

export type ParameterFormat = "POSITIONAL" | "NAMED";

export interface NamedParam {
	param_name: string;
	example: string;
}

// --- Components -----------------------------------------------------------

export interface HeaderTextComponent {
	type: "HEADER";
	format: "TEXT";
	/** max 60 chars, supports 1 variable */
	text: string;
	example?: {
		header_text?: [string];
		header_text_named_params?: NamedParam[];
	};
}

export interface HeaderMediaComponent {
	type: "HEADER";
	format: "IMAGE" | "VIDEO" | "DOCUMENT";
	/** handle returned from Meta's resumable upload API for sample media */
	example: { header_handle: [string]; header_url?: [string] };
}

export interface HeaderLocationComponent {
	type: "HEADER";
	format: "LOCATION";
}

export interface BodyComponent {
	type: "BODY";
	/** max 1024 chars, supports N variables */
	text: string;
	example?: {
		body_text?: [string[]];
		body_text_named_params?: NamedParam[];
	};
}

export interface FooterComponent {
	type: "FOOTER";
	/** max 60 chars, NO variables */
	text: string;
}

export interface ButtonsComponent {
	type: "BUTTONS";
	buttons: WaButton[];
}

// --- Buttons --------------------------------------------------------------

export interface ButtonQuickReply {
	type: "QUICK_REPLY";
	text: string;
}

export interface ButtonPhoneNumber {
	type: "PHONE_NUMBER";
	text: string;
	phone_number: string;
}

export interface ButtonUrl {
	type: "URL";
	text: string;
	url: string;
	example?: [string];
	/** MM API only: Android app package name for deep-link attribution (BORD-364) */
	android_app_package_name?: string; // e.g. 'com.example.myapp'
	/** MM API only: Android deep-link URL for attribution (BORD-364) */
	android_deep_link_url?: string; // e.g. 'myapp://product/123'
}

export interface ButtonCopyCode {
	type: "COPY_CODE";
	example: [string];
}

export interface ButtonOtp {
	type: "OTP";
	otp_type: "COPY_CODE" | "ONE_TAP" | "ZERO_TAP";
	text?: string;
	autofill_text?: string;
	package_name?: string;
	signature_hash?: string;
	zero_tap_terms_accepted?: boolean;
}

export interface ButtonFlow {
	type: "FLOW";
	text: string;
	flow_id?: string;
	flow_name?: string;
	flow_action: "navigate" | "data_exchange";
	navigate_screen?: string;
	icon?: "PROMOTION" | "DOCUMENT" | "REVIEW";
}

export interface ButtonVoiceCall {
	type: "VOICE_CALL";
	text: string;
}

export type WaButton =
	| ButtonQuickReply
	| ButtonPhoneNumber
	| ButtonUrl
	| ButtonCopyCode
	| ButtonOtp
	| ButtonFlow
	| ButtonVoiceCall;

// --- Call Permission Request (BORD-365) ------------------------------------

export interface CallPermissionRequestComponent {
	type: "CALL_PERMISSION_REQUEST";
	/** The button label shown to the user, e.g. 'Tap to allow us to call you' */
	text: string;
}

// --- Limited-Time Offer (BORD-359) -----------------------------------------

export interface LimitedTimeOfferComponent {
	type: "LIMITED_TIME_OFFER";
	limited_time_offer: {
		text: string; // e.g. 'Offer expires soon'
		has_expiration: boolean;
		expiration_time_ms?: number; // Unix ms
	};
}

// --- Carousel (BORD-368) ---------------------------------------------------

export interface CarouselCardComponent {
	type: "HEADER" | "BODY" | "BUTTONS";
	/** Image or video (header only). */
	format?: "IMAGE" | "VIDEO";
	text?: string;
	example?: {
		header_handle?: [string];
		body_text?: [string[]];
	};
	buttons?: WaButton[];
}

export interface CarouselCard {
	components: CarouselCardComponent[];
}

export interface CarouselComponent {
	type: "CAROUSEL";
	cards: CarouselCard[];
}

export type WaComponent =
	| HeaderTextComponent
	| HeaderMediaComponent
	| HeaderLocationComponent
	| BodyComponent
	| FooterComponent
	| ButtonsComponent
	| CarouselComponent
	| LimitedTimeOfferComponent
	| CallPermissionRequestComponent;

// --- Creative Optimizations (BORD-366) ------------------------------------

export interface CreativeFeaturesSpec {
	/** Sampling rate for opt-in/opt-out engagement signals (0.0–1.0). */
	using_opt_in_out_signals?: { sampling_rate: number };
	/** Let Meta test image variations. */
	image_handle?: boolean;
	/** Let Meta test body text variations. */
	body_text?: boolean;
}

export interface DegreesOfFreedomSpec {
	creative_features_spec: CreativeFeaturesSpec;
}

export interface WaTemplate {
	/** internal Switchbord id (uuid) */
	id: string;
	/** returned by Meta after successful submit */
	metaId?: string;
	/** [a-z0-9_]{1,512} */
	name: string;
	/** BCP-47 + underscore locale, e.g. en_US */
	language: string;
	category: TemplateCategory;
	parameterFormat: ParameterFormat;
	status: TemplateStatus;
	rejectionReason?: string;
	qualityScore?: "GREEN" | "YELLOW" | "RED" | "UNKNOWN";
	components: WaComponent[];
	/** BORD-366: degrees_of_freedom_spec for Meta creative A/B optimizations (MM API). */
	degreesOfFreedomSpec?: DegreesOfFreedomSpec;
	createdAt: string;
	updatedAt: string;
}
