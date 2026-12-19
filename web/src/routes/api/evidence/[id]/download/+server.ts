import { Readable } from 'node:stream';
import {
	getRuntimeAuthService,
	readSessionToken
} from '../../../../../lib/server/auth/http';
import { getAppDatabase } from '../../../../../lib/server/db/client';
import { ConfigError } from '../../../../../lib/server/errors';
import { UploadService } from '../../../../../lib/server/evidence';
import type { RequestHandler } from './$types';

function jsonError(status: number, code: string, message: string): Response {
	return new Response(JSON.stringify({ code, message }), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'private, no-store',
			'x-content-type-options': 'nosniff'
		}
	});
}

function safeAsciiFilename(name: string): string {
	const cleaned = name
		.replace(/[\u0000-\u001f\u007f"\\/]/g, '_')
		.replace(/[^\x20-\x7e]/g, '_')
		.trim();
	return cleaned.length > 0 ? cleaned.slice(0, 120) : 'demo-evidence';
}

export const GET: RequestHandler = async ({ params, cookies }) => {
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		return jsonError(401, 'auth.unauthorized', 'Authentication required');
	}
	const service = new UploadService(getAppDatabase(), { env: process.env });
	try {
		const download = await service.downloadEvidence({
			actor: session.admin.actor,
			demoId: params.id
		});
		const filename = safeAsciiFilename(download.originalFilename);
		const headers: Record<string, string> = {
			'content-type': download.contentType,
			'content-length': String(download.sizeBytes),
			'content-disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(download.originalFilename)}`,
			'cache-control': 'private, no-store',
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
			'cross-origin-resource-policy': 'same-origin'
		};
		if (download.sha256) headers['x-upload-sha256'] = download.sha256;
		const body = Readable.toWeb(download.stream) as unknown as BodyInit;
		return new Response(body, { status: 200, headers });
	} catch (error) {
		if (error instanceof ConfigError) {
			return jsonError(error.status, error.code, error.message);
		}
		return jsonError(500, 'upload.storage_failed', 'Could not read demo evidence');
	}
};
