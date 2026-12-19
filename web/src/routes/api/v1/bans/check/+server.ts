import type { RequestHandler } from './$types';
import { PUBLIC_CHECK_JSON_HEADERS, internalErrorBody } from '../../../../../lib/server/api/public-check';
import { resolveClientIp } from '../../../../../lib/server/api/proxy';
import { getRuntimePublicCheckService } from '../../../../../lib/server/api/runtime';
import { getAppDatabase } from '../../../../../lib/server/db/client';

export const GET: RequestHandler = async (event) => {
	try {
		const env = process.env;
		const db = getAppDatabase();
		const service = getRuntimePublicCheckService(db, env);
		const clientIp = resolveClientIp(event, env);
		const result = await service.handle(event.url.searchParams, clientIp);
		return new Response(JSON.stringify(result.body), {
			status: result.status,
			headers: result.headers
		});
	} catch {
		// Never leak database errors, connection details, configuration values,
		// or query input. Redis failures are handled inside the service and
		// never reach this 500 path.
		return new Response(JSON.stringify(internalErrorBody()), {
			status: 500,
			headers: PUBLIC_CHECK_JSON_HEADERS
		});
	}
};
