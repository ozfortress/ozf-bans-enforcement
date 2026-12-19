import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	PUBLIC_CHECK_SCHEMA_VERSION,
	PublicCheckErrorCodes,
	parsePublicCheckQuery
} from '../../../src/lib/server/api/public-check';
import { ConfigError } from '../../../src/lib/server/errors';

function expectQueryError(query: string, code: string): void {
	let caught: unknown;
	try {
		parsePublicCheckQuery(new URLSearchParams(query));
	} catch (error) {
		caught = error;
	}
	expect(caught, `expected ${code} for ${query}`).toBeInstanceOf(ConfigError);
	const configError = caught as ConfigError;
	expect(configError.code).toBe(code);
	expect(configError.status).toBe(400);
}

describe('public check v1 query parsing', () => {
	const steam2 = 'STEAM_0:0:450000000';
	const steam3 = '[U:1:900000000]';
	const steam3Bare = 'U:1:900000000';
	const steam64 = '76561198860265728';

	it('canonicalizes Steam2, Steam3, and Steam64 to the same Steam64 identity', () => {
		for (const input of [steam2, steam3, steam3Bare, steam64]) {
			const parsed = parsePublicCheckQuery(new URLSearchParams({ steamid: input }));
			expect(parsed).toEqual({ type: 'steamid', value: steam64 });
		}
		expect(PUBLIC_CHECK_SCHEMA_VERSION).toBe(1);
	});

	it('trims whitespace around Steam and IP input', () => {
		expect(parsePublicCheckQuery(new URLSearchParams({ steamid: `  ${steam2}  ` }))).toEqual({
			type: 'steamid',
			value: steam64
		});
		expect(parsePublicCheckQuery(new URLSearchParams({ ip: ' 192.0.2.10 ' }))).toEqual({
			type: 'ip',
			value: '192.0.2.10'
		});
	});

	it('canonicalizes IPv4 and IPv6 input', () => {
		expect(parsePublicCheckQuery(new URLSearchParams({ ip: '192.0.2.10' }))).toEqual({
			type: 'ip',
			value: '192.0.2.10'
		});
		expect(
			parsePublicCheckQuery(
				new URLSearchParams({ ip: '2001:0DB8:0000:0000:0000:0000:0000:0010' })
			)
		).toEqual({ type: 'ip', value: '2001:db8::10' });
	});

	it('ignores unrelated query parameters', () => {
		expect(
			parsePublicCheckQuery(new URLSearchParams({ steamid: steam2, cache_bust: '1' }))
		).toEqual({ type: 'steamid', value: steam64 });
	});

	it('rejects missing, ambiguous, and repeated selectors with stable codes', () => {
		expectQueryError('', PublicCheckErrorCodes.QueryRequired);
		expectQueryError('cache_bust=1', PublicCheckErrorCodes.QueryRequired);
		expectQueryError(`steamid=${encodeURIComponent(steam2)}&ip=192.0.2.10`, PublicCheckErrorCodes.AmbiguousQuery);
		expectQueryError(
			`steamid=${encodeURIComponent(steam2)}&steamid=${encodeURIComponent(steam64)}`,
			PublicCheckErrorCodes.AmbiguousQuery
		);
		expectQueryError('ip=192.0.2.10&ip=192.0.2.11', PublicCheckErrorCodes.AmbiguousQuery);
	});

	it('rejects blank and malformed identity input with stable codes', () => {
		expectQueryError('steamid=', PublicCheckErrorCodes.SteamIdRequired);
		expectQueryError('steamid=%20%20', PublicCheckErrorCodes.SteamIdRequired);
		expectQueryError('who=1&steamid=', PublicCheckErrorCodes.SteamIdRequired);
		expectQueryError('ip=', PublicCheckErrorCodes.IpRequired);
		expectQueryError('ip=%20%20', PublicCheckErrorCodes.IpRequired);

		for (const invalid of [
			'not-a-steamid',
			'STEAM_2:0:1',
			'STEAM_0:2:1',
			'76561197960265727',
			`${steam2}' OR '1'='1`,
			"76561198860265728' OR 1=1--"
		]) {
			expectQueryError(`steamid=${encodeURIComponent(invalid)}`, PublicCheckErrorCodes.InvalidSteamId);
		}

		for (const invalid of [
			'999.999.999.999',
			'192.168.001.001',
			'192.0.2.10/24',
			'2001:db8:::1',
			"192.0.2.10' OR 1=1--",
			'not-an-ip'
		]) {
			expectQueryError(`ip=${encodeURIComponent(invalid)}`, PublicCheckErrorCodes.InvalidIp);
		}
	});
});

type JsonSchema = Record<string, unknown> & {
	$ref?: string;
	type?: string | string[];
	oneOf?: JsonSchema[];
	required?: string[];
	properties?: Record<string, JsonSchema>;
	additionalProperties?: boolean;
	items?: JsonSchema;
	enum?: unknown[];
	const?: unknown;
	format?: string;
};

function resolveRef(doc: Record<string, unknown>, ref: string): JsonSchema {
	expect(ref.startsWith('#/'), `unsupported $ref ${ref}`).toBe(true);
	let current: unknown = doc;
	for (const rawSegment of ref.slice(2).split('/')) {
		const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
		expect(current, `dangling $ref ${ref}`).toBeTypeOf('object');
		current = (current as Record<string, unknown>)[segment];
		expect(current, `dangling $ref ${ref}`).toBeDefined();
	}
	return current as JsonSchema;
}

function matchesType(type: string, value: unknown): boolean {
	switch (type) {
		case 'object':
			return value !== null && typeof value === 'object' && !Array.isArray(value);
		case 'array':
			return Array.isArray(value);
		case 'integer':
			return typeof value === 'number' && Number.isInteger(value);
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'string':
			return typeof value === 'string';
		case 'boolean':
			return typeof value === 'boolean';
		case 'null':
			return value === null;
		default:
			return false;
	}
}

function validateSchema(
	schema: JsonSchema,
	value: unknown,
	doc: Record<string, unknown>,
	path = '$'
): string[] {
	if (schema.$ref) {
		return validateSchema(resolveRef(doc, schema.$ref), value, doc, path);
	}
	const errors: string[] = [];
	if (schema.oneOf) {
		const matches = schema.oneOf.filter(
			(branch) => validateSchema(branch, value, doc, path).length === 0
		);
		if (matches.length !== 1) {
			errors.push(`${path}: expected exactly one oneOf branch to match, got ${matches.length}`);
		}
		return errors;
	}
	if ('const' in schema && value !== schema.const) {
		errors.push(`${path}: expected const ${String(schema.const)}`);
	}
	if (schema.enum && !schema.enum.includes(value)) {
		errors.push(`${path}: value not in enum`);
	}
	if (schema.type !== undefined) {
		const types = Array.isArray(schema.type) ? schema.type : [schema.type];
		if (!types.some((type) => matchesType(type, value))) {
			errors.push(`${path}: expected type ${types.join('|')}`);
			return errors;
		}
	}
	if (schema.format === 'date-time' && typeof value === 'string') {
		if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) || Number.isNaN(Date.parse(value))) {
			errors.push(`${path}: invalid date-time`);
		}
	}
	if (matchesType('object', value)) {
		const record = value as Record<string, unknown>;
		for (const key of schema.required ?? []) {
			if (!(key in record)) errors.push(`${path}: missing required property ${key}`);
		}
		for (const [key, child] of Object.entries(record)) {
			const childSchema = schema.properties?.[key];
			if (childSchema) {
				errors.push(...validateSchema(childSchema, child, doc, `${path}.${key}`));
			} else if (schema.additionalProperties === false) {
				errors.push(`${path}: unexpected property ${key}`);
			}
		}
	}
	if (Array.isArray(value) && schema.items) {
		value.forEach((item, index) => {
			errors.push(...validateSchema(schema.items!, item, doc, `${path}[${index}]`));
		});
	}
	return errors;
}

function collectRefs(value: unknown, refs: string[] = []): string[] {
	if (Array.isArray(value)) {
		for (const item of value) collectRefs(item, refs);
	} else if (value !== null && typeof value === 'object') {
		for (const [key, child] of Object.entries(value)) {
			if (key === '$ref' && typeof child === 'string') refs.push(child);
			else collectRefs(child, refs);
		}
	}
	return refs;
}

describe('frozen v1 contract documents', () => {
	const openapiUrl = new URL('../../../static/openapi.json', import.meta.url);
	const docsUrl = new URL('../../../../docs/public-api.md', import.meta.url);
	const openapi = JSON.parse(readFileSync(openapiUrl, 'utf8')) as Record<string, unknown>;
	const docs = readFileSync(docsUrl, 'utf8');

	it('publishes a valid OpenAPI 3.1 document with resolvable references', () => {
		expect(openapi.openapi).toMatch(/^3\.1\./);
		const refs = collectRefs(openapi);
		expect(refs.length).toBeGreaterThan(5);
		for (const ref of refs) resolveRef(openapi, ref);
	});

	it('declares the single check endpoint with exactly the steamid and ip query parameters', () => {
		const paths = openapi.paths as Record<string, Record<string, unknown>>;
		expect(Object.keys(paths)).toEqual(['/api/v1/bans/check']);
		const operation = paths['/api/v1/bans/check'].get as Record<string, unknown>;
		expect(operation).toBeDefined();
		const parameters = operation.parameters as Array<Record<string, unknown>>;
		expect(parameters.map((parameter) => parameter.name).sort()).toEqual(['ip', 'steamid']);
		for (const parameter of parameters) {
			expect(parameter.in).toBe('query');
			expect(parameter.required).toBe(false);
		}
		const responses = operation.responses as Record<string, unknown>;
		expect(Object.keys(responses).sort()).toEqual(['200', '400', '500']);
	});

	it('freezes the exact response keys and privacy-safe property sets', () => {
		const schemas = (openapi.components as Record<string, unknown>).schemas as Record<string, JsonSchema>;
		expect(schemas.PublicCheckResponse.required).toEqual([
			'schemaVersion',
			'checkedAt',
			'query',
			'banned',
			'ban',
			'commsBanned',
			'comms'
		]);
		expect(Object.keys(schemas.PublicCheckResponse.properties!).sort()).toEqual(
			['schemaVersion', 'checkedAt', 'query', 'banned', 'ban', 'commsBanned', 'comms'].sort()
		);
		expect(schemas.PublicCheckQuery.required).toEqual(['type', 'value']);
		expect(Object.keys(schemas.PublicCheckQuery.properties!).sort()).toEqual(['type', 'value']);
		expect(schemas.PublicCheckBan.required).toEqual([
			'id',
			'playerName',
			'reason',
			'createdAt',
			'expiresAt',
			'permanent'
		]);
		expect(schemas.PublicCheckComms.required).toEqual([
			'id',
			'type',
			'reason',
			'createdAt',
			'expiresAt',
			'permanent'
		]);
		for (const schema of [
			schemas.PublicCheckResponse,
			schemas.PublicCheckQuery,
			schemas.PublicCheckBan,
			schemas.PublicCheckComms,
			schemas.PublicCheckErrorResponse
		]) {
			expect(schema.additionalProperties).toBe(false);
		}
		for (const forbidden of ['adminId', 'adminEmail', 'adminIp', 'playerIp', 'ip', 'notes', 'email', 'source']) {
			expect(schemas.PublicCheckBan.properties).not.toHaveProperty(forbidden);
			expect(schemas.PublicCheckComms.properties).not.toHaveProperty(forbidden);
		}
	});

	it('validates every OpenAPI example against its response schema', () => {
		const operation = (
			(openapi.paths as Record<string, Record<string, Record<string, unknown>>>)[
				'/api/v1/bans/check'
			]
		).get;
		const responses = operation.responses as Record<string, Record<string, unknown>>;
		let checked = 0;
		for (const status of ['200', '400', '500']) {
			const content = (responses[status].content as Record<string, Record<string, unknown>>)[
				'application/json'
			];
			const schema = content.schema as JsonSchema;
			const examples = content.examples as Record<string, { value: unknown }>;
			expect(Object.keys(examples).length).toBeGreaterThan(0);
			for (const [name, example] of Object.entries(examples)) {
				const errors = validateSchema(schema, example.value, openapi);
				expect(errors, `${status} example ${name}`).toEqual([]);
				checked += 1;
			}
		}
		expect(checked).toBeGreaterThanOrEqual(8);
	});

	it('keeps docs/public-api.md aligned with the frozen contract', () => {
		for (const required of [
			'GET /api/v1/bans/check',
			'schemaVersion',
			'checkedAt',
			'query',
			'banned',
			'ban',
			'commsBanned',
			'comms',
			'playerName',
			'reason',
			'createdAt',
			'expiresAt',
			'permanent',
			'removed_at IS NULL',
			'is_permanent = 1 OR ends_at > now',
			'is_permanent DESC, created_at DESC, id DESC',
			'Steam2',
			'Steam3',
			'Steam64',
			'IPv4',
			'IPv6',
			...Object.values(PublicCheckErrorCodes)
		]) {
			expect(docs, `docs missing ${required}`).toContain(required);
		}
	});
});
