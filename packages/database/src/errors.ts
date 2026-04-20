export class DatabaseError extends Error {
	constructor(
		message: string,
		public readonly cause?: unknown,
	) {
		super(message);
		this.name = "DatabaseError";
	}
}

export class NotFoundError extends DatabaseError {
	constructor(resource: string, id: string) {
		super(`${resource} not found: ${id}`);
		this.name = "NotFoundError";
	}
}

export class AuthError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AuthError";
	}
}
