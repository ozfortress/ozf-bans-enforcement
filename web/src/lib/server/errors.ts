/**
 * Shared typed configuration/auth errors for server-side modules.
 *
 * `code` is a stable machine-readable identifier used by API handlers and
 * tests; `status` is the suggested HTTP status for the web layer.
 */
export class ConfigError extends Error {
	readonly code: string;
	readonly status: number;
	readonly details?: Record<string, unknown>;

	constructor(
		code: string,
		message: string,
		options: { status?: number; details?: Record<string, unknown>; cause?: unknown } = {}
	) {
		super(message, options.cause === undefined ? undefined : { cause: options.cause });
		this.name = 'ConfigError';
		this.code = code;
		this.status = options.status ?? 400;
		if (options.details !== undefined) this.details = options.details;
	}

	toJSON(): { code: string; message: string; details?: Record<string, unknown> } {
		return {
			code: this.code,
			message: this.message,
			...(this.details === undefined ? {} : { details: this.details })
		};
	}
}

export function isConfigError(error: unknown): error is ConfigError {
	return error instanceof ConfigError;
}
