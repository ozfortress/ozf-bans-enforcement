import { createConnection } from 'node:net';
import mysql from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import { TEST_SERVICE_PORTS, TEST_SERVICE_URLS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';

function pingRedis(port: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = createConnection({ host: '127.0.0.1', port });
		let data = '';
		socket.setEncoding('utf8');
		socket.setTimeout(5_000, () => {
			socket.destroy();
			reject(new Error('redis ping timeout'));
		});
		socket.on('connect', () => socket.write('*1\r\n$4\r\nPING\r\n'));
		socket.on('data', (chunk: string) => {
			data += chunk;
			if (data.includes('+PONG')) {
				socket.end();
				resolve(data);
			}
		});
		socket.on('error', reject);
	});
}

describe.skipIf(!servicesEnabled)('docker test services smoke', () => {
	it('MariaDB has the synthetic fixture loaded into sourcebans_legacy', async () => {
		const connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'root',
			password: 'test-root-password'
		});
		try {
			const [databaseRows] = await connection.query('SHOW DATABASES');
			const databases = (databaseRows as Array<{ Database: string }>).map((row) => row.Database);
			expect(databases).toEqual(expect.arrayContaining(['sourcebans_legacy', 'ozf_bans_test']));

			const expectedCounts: Record<string, number> = {
				sb_admins: 6,
				sb_bans: 11,
				sb_comms: 8,
				sb_comments: 4,
				sb_notes: 2,
				sb_settings: 20,
				sb_servers: 2,
				sb_protests: 2,
				sb_submissions: 2
			};
			for (const [table, count] of Object.entries(expectedCounts)) {
				const [rows] = await connection.query(
					'SELECT COUNT(*) AS n FROM `sourcebans_legacy`.`' + table + '`'
				);
				expect((rows as Array<{ n: number }>)[0].n, table).toBe(count);
			}

			const [trailing] = await connection.query(
				"SELECT COUNT(*) AS n FROM `sourcebans_legacy`.`sb_admins` WHERE authid LIKE '% '"
			);
			expect((trailing as Array<{ n: number }>)[0].n).toBeGreaterThanOrEqual(2);
		} finally {
			await connection.end();
		}
	});

	it('Redis responds to PING', async () => {
		const response = await pingRedis(TEST_SERVICE_PORTS.redis);
		expect(response).toContain('+PONG');
	});

	it('Mailpit API is reachable', async () => {
		const response = await fetch(TEST_SERVICE_URLS.mailpit + '/api/v1/info', {
			signal: AbortSignal.timeout(5_000)
		});
		expect(response.status).toBe(200);
		const info = (await response.json()) as { Version?: string };
		expect(typeof info.Version).toBe('string');
	});

	it('fake webhook server reports health and controllable fault modes', async () => {
		const health = await fetch(TEST_SERVICE_URLS.fakeWebhook + '/__health', {
			signal: AbortSignal.timeout(5_000)
		});
		expect(health.status).toBe(200);
		expect(await health.json()).toMatchObject({ ok: true });

		const setMode = await fetch(TEST_SERVICE_URLS.fakeWebhook + '/__control/mode', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ mode: 'error500' }),
			signal: AbortSignal.timeout(5_000)
		});
		expect(setMode.status).toBe(200);

		const failed = await fetch(TEST_SERVICE_URLS.fakeWebhook + '/api/webhooks/1/synthetic', {
			method: 'POST',
			body: '{"content":"synthetic"}',
			signal: AbortSignal.timeout(5_000)
		});
		expect(failed.status).toBe(500);

		const reset = await fetch(TEST_SERVICE_URLS.fakeWebhook + '/__control/reset', {
			method: 'POST',
			signal: AbortSignal.timeout(5_000)
		});
		expect(reset.status).toBe(200);
	});
});
