import { sql } from 'drizzle-orm';
import { getAppDatabase } from '../../lib/server/db/client';
import { getStartupState } from '../../lib/server/runtime/bootstrap';

const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export async function GET() {
	let db = 'ok';
	try {
		await getAppDatabase().execute(sql`SELECT 1`);
	} catch {
		db = 'unavailable';
	}
	const startup = getStartupState();
	const production = process.env.RUN_STARTUP_RUNTIME === '1';
	const workerRunning = startup.worker?.running === true;
	const healthy = db === 'ok' && (!production || (startup.started && workerRunning));
	return new Response(
		JSON.stringify({
			ok: healthy,
			db,
			worker: production
				? { started: startup.started, running: workerRunning }
				: { started: startup.started, running: workerRunning }
		}),
		{ status: healthy ? 200 : 503, headers }
	);
}
