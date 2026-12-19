import { ConfigError } from '../errors';

function validationError(code: string, message: string): ConfigError {
	return new ConfigError(code, message, { status: 400 });
}

/** Trim and validate a required label (reason label or preset label). */
export function parseLabelValue(raw: unknown, field: string, maxLength: number): string {
	if (typeof raw !== 'string') {
		throw validationError('validation.required', `${field} is required`);
	}
	const value = raw.trim();
	if (value === '') {
		throw validationError('validation.required', `${field} must not be blank`);
	}
	if (value.length > maxLength) {
		throw validationError('validation.too_long', `${field} must be at most ${maxLength} characters`);
	}
	return value;
}

/** Preset machine name: letters, digits, dash/underscore, no spaces. */
export function parsePresetName(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw validationError('validation.required', 'Preset name is required');
	}
	const value = raw.trim();
	if (value === '') {
		throw validationError('validation.required', 'Preset name must not be blank');
	}
	if (value.length > 64) {
		throw validationError('validation.too_long', 'Preset name must be at most 64 characters');
	}
	if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) {
		throw validationError(
			'validation.invalid_name',
			'Preset name may contain only letters, digits, dashes, and underscores'
		);
	}
	return value;
}

export function parseOptionalDescription(raw: unknown): string | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== 'string') {
		throw validationError('validation.invalid_type', 'Description must be a string');
	}
	const value = raw.trim();
	if (value === '') return null;
	if (value.length > 255) {
		throw validationError('validation.too_long', 'Description must be at most 255 characters');
	}
	return value;
}

export function parseBooleanInput(raw: unknown, field: string): boolean {
	if (typeof raw === 'boolean') return raw;
	if (raw === 1 || raw === 0) return raw === 1;
	if (typeof raw === 'string') {
		const value = raw.trim().toLowerCase();
		if (value === '1' || value === 'true') return true;
		if (value === '0' || value === 'false') return false;
	}
	throw validationError('validation.invalid_boolean', `${field} must be true or false`);
}

/** Positive whole number of seconds; accepts numeric strings from forms. */
export function parseDurationSeconds(raw: unknown): number {
	let value: number;
	if (typeof raw === 'number') {
		value = raw;
	} else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
		value = Number(raw.trim());
	} else {
		throw validationError(
			'validation.invalid_duration',
			'Duration must be a positive whole number of seconds'
		);
	}
	if (!Number.isSafeInteger(value) || value <= 0 || value > 4_294_967_295) {
		throw validationError(
			'validation.invalid_duration',
			'Duration must be a positive whole number of seconds'
		);
	}
	return value;
}

export function parseId(raw: unknown): number {
	const value = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
		throw validationError('validation.invalid_id', 'A valid numeric id is required');
	}
	return value;
}

export function parseOrderedIds(raw: unknown): number[] {
	if (!Array.isArray(raw)) {
		throw validationError('validation.invalid_order', 'Order must be an array of ids');
	}
	const ids = raw.map((item) => parseId(item));
	if (new Set(ids).size !== ids.length) {
		throw validationError('validation.invalid_order', 'Order must not contain duplicate ids');
	}
	return ids;
}

export function isMysqlDuplicateError(error: unknown): boolean {
	if (error === null || typeof error !== 'object') return false;
	const record = error as { code?: unknown; cause?: { code?: unknown } };
	return record.code === 'ER_DUP_ENTRY' || record.cause?.code === 'ER_DUP_ENTRY';
}

export function translateWriteError(error: unknown, duplicateCode: string, duplicateMessage: string): never {
	if (error instanceof ConfigError) throw error;
	if (isMysqlDuplicateError(error)) {
		throw new ConfigError(duplicateCode, duplicateMessage, { status: 409 });
	}
	throw error;
}
