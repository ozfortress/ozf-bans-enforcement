/**
 * Structured, secret-free logging for public API cache/limiter failures.
 * Events are single-line JSON; never include Redis URLs, credentials, client
 * IPs, query input, or response bodies.
 */
export interface PublicApiLogger {
	error(event: Record<string, unknown>): void;
}

export const structuredPublicApiLogger: PublicApiLogger = {
	error(event: Record<string, unknown>): void {
		console.error(JSON.stringify(event));
	}
};

function safeMessage(error: unknown): string | undefined {
	if (!(error instanceof Error)) return undefined;
	return error.message
		.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[redacted-url]')
		.slice(0, 200);
}

export function redisErrorFields(error: unknown): Record<string, unknown> {
	const record = error instanceof Error ? (error as Error & { code?: unknown }) : null;
	return {
		level: 'error',
		event: 'public_api.redis_unavailable',
		errorName: record?.name ?? typeof error,
		...(record && typeof record.code === 'string' && record.code.length > 0
			? { errorCode: record.code }
			: {}),
		...(safeMessage(error) ? { errorMessage: safeMessage(error) } : {})
	};
}

export function logRedisFailure(
	logger: PublicApiLogger | undefined,
	component: 'cache_get' | 'cache_set' | 'rate_limit' | 'cache_invalidation',
	error: unknown
): void {
	const sink = logger ?? structuredPublicApiLogger;
	sink.error({ ...redisErrorFields(error), component });
}
