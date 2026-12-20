import { sql } from 'drizzle-orm';
import { getRuntimeRedisClient } from '../../lib/server/api/redis';
import { getAppDatabase } from '../../lib/server/db/client';

const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export async function GET() {
	let db = 'ok';
	try {
		await getAppDatabase().execute(sql`SELECT 1`);
	} catch {
		db = 'unavailable';
	}
	let redis = 'not_configured';
	if (process.env.REDIS_URL?.trim()) {
		redis = 'unavailable';
		try {
			const client = getRuntimeRedisClient(process.env);
			if (client) {
				await client.ping();
				redis = 'ok';
			}
		} catch {
			redis = 'unavailable';
		}
	}
	const ready = db === 'ok';
	return new Response(JSON.stringify({ ok: ready, db, redis }), {
		status: ready ? 200 : 503,
		headers
	});
}
