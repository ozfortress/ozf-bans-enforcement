import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { rmSync } from 'node:fs';
import { E2E_DB, E2E_UPLOAD_DIR } from './e2e-config';

export default async function globalSetup(): Promise<void> {
	rmSync(E2E_UPLOAD_DIR, { recursive: true, force: true });
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		const db = drizzle({ client: connection });
		await migrate(db, {
			migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url))
		});
	} finally {
		await connection.end();
	}
}
