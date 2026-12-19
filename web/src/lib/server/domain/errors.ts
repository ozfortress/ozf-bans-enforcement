/**
 * Stable validation/error codes for the ozf-bans domain layer.
 *
 * These codes are part of the public contract (API 400 responses, admin form
 * errors, importer anomalies). Never reuse a code for a different meaning and
 * never surface raw driver/SQL errors as a validation code.
 */
export const ValidationCodes = {
	/** A required identity value was blank or missing. */
	IdentityRequired: 'identity_required',
	/** A Steam2/Steam3/Steam64 input was malformed or out of range. */
	InvalidSteamId: 'invalid_steam_id',
	/** A required IP address value was blank or missing. */
	IpRequired: 'ip_required',
	/** An IPv4/IPv6 input was malformed. */
	InvalidIp: 'invalid_ip',
	/** An IANA timezone name was blank or unknown. */
	InvalidTimeZone: 'invalid_timezone',
	/** A datetime-local or timestamp string was malformed. */
	InvalidDateTime: 'invalid_datetime',
	/** The local wall time does not exist in the site timezone (DST gap). */
	NonexistentLocalTime: 'nonexistent_local_time',
	/** An explicit end date was not in the future. */
	EndDateInPast: 'end_date_in_past',
	/** A duration input had an unsupported shape or non-integer value. */
	InvalidDuration: 'invalid_duration',
	/** A duration was negative. */
	NegativeLength: 'negative_length',
	/** A timed duration was zero. */
	ZeroLength: 'zero_length',
	/** A duration exceeded the maximum supported length. */
	LengthTooLarge: 'length_too_large'
} as const;

export type ValidationCode = (typeof ValidationCodes)[keyof typeof ValidationCodes];

export interface ValidationErrorOptions {
	/** Form/API field the error belongs to (e.g. `steamid`, `ends_at`). */
	field?: string;
	/** Structured, non-sensitive context for logging/UI. */
	details?: Record<string, unknown>;
}

/**
 * Typed domain validation error carrying a stable {@link ValidationCode}.
 * Callers map `code` to HTTP statuses/messages; `details` must never include
 * raw SQL, credentials, or PII beyond what the caller passed in.
 */
export class ValidationError extends Error {
	readonly code: ValidationCode;
	readonly field?: string;
	readonly details?: Record<string, unknown>;

	constructor(code: ValidationCode, message: string, options: ValidationErrorOptions = {}) {
		super(message);
		this.name = 'ValidationError';
		this.code = code;
		this.field = options.field;
		this.details = options.details;
		Object.setPrototypeOf(this, ValidationError.prototype);
	}
}

export function isValidationError(error: unknown): error is ValidationError {
	return error instanceof ValidationError;
}
