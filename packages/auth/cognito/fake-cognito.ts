/**
 * Test-only fake of the Cognito user-pool API (BORD-1112). It records every
 * command (operation + input) and answers from per-operation handlers; an
 * operation without a handler fails loudly. Never import from runtime code.
 */
import {
	AdminDeleteUserCommand,
	AdminGetUserCommand,
	AdminSetUserPasswordCommand,
	AdminUserGlobalSignOutCommand,
	ConfirmForgotPasswordCommand,
	ConfirmSignUpCommand,
	ForgotPasswordCommand,
	GlobalSignOutCommand,
	InitiateAuthCommand,
	ResendConfirmationCodeCommand,
	RevokeTokenCommand,
	SignUpCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import type { CognitoClient } from "./client";

const COMMANDS = [
	["AdminDeleteUser", AdminDeleteUserCommand],
	["AdminGetUser", AdminGetUserCommand],
	["AdminSetUserPassword", AdminSetUserPasswordCommand],
	["AdminUserGlobalSignOut", AdminUserGlobalSignOutCommand],
	["ConfirmForgotPassword", ConfirmForgotPasswordCommand],
	["ConfirmSignUp", ConfirmSignUpCommand],
	["ForgotPassword", ForgotPasswordCommand],
	["GlobalSignOut", GlobalSignOutCommand],
	["InitiateAuth", InitiateAuthCommand],
	["ResendConfirmationCode", ResendConfirmationCodeCommand],
	["RevokeToken", RevokeTokenCommand],
	["SignUp", SignUpCommand],
] as const;

export type FakeCognitoOperation = (typeof COMMANDS)[number][0];

export type FakeCognitoInput = Record<string, unknown>;

export type FakeCognitoHandler = (
	input: FakeCognitoInput,
	call: number,
) => unknown;

export interface FakeCognitoCall {
	readonly operation: FakeCognitoOperation | "Unknown";
	readonly input: FakeCognitoInput;
}

/** An SDK-shaped service error; the message carries fake "PII" on purpose. */
export const cognitoError = (
	name: string,
	message = `${name}: upstream detail for operator@example.test code 123456`,
): Error => Object.assign(new Error(message), { name, $fault: "client" });

export const createFakeCognito = (
	handlers: Partial<Record<FakeCognitoOperation, FakeCognitoHandler>> = {},
) => {
	const calls: FakeCognitoCall[] = [];
	const counts = new Map<string, number>();
	const send = async (command: unknown) => {
		const entry = COMMANDS.find(([, Command]) => command instanceof Command);
		const operation = entry?.[0] ?? "Unknown";
		const input = (command as { input: FakeCognitoInput }).input;
		calls.push({ operation, input });
		const call = (counts.get(operation) ?? 0) + 1;
		counts.set(operation, call);
		const handler = entry ? handlers[entry[0]] : undefined;
		if (!handler) {
			throw cognitoError("UnexpectedOperationInTest", operation);
		}
		return handler(input, call);
	};
	return {
		client: { send } as unknown as CognitoClient,
		calls,
		handlers,
		operations: () => calls.map((entry) => entry.operation),
	};
};

export type FakeCognito = ReturnType<typeof createFakeCognito>;
