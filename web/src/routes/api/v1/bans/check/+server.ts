import type { RequestHandler } from './$types';
import {
	PUBLIC_CHECK_JSON_HEADERS,
	handlePublicCheckRequest,
	internalErrorBody,
	publicCheckJsonResponse
} from '../../../../../lib/server/api/public-check';
import { getAppDatabase } from '../../../../../lib/server/db/client';

export const GET: RequestHandler = async ({ url }) => {
	try {
		const result = await handlePublicCheckRequest(getAppDatabase(), url.searchParams);
		return publicCheckJsonResponse(result);
	} catch {
		// Never leak database errors, connection details, or query input.
		return new Response(JSON.stringify(internalErrorBody()), {
			status: 500,
			headers: PUBLIC_CHECK_JSON_HEADERS
		});
	}
};
