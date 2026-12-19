import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import type { AppDatabase } from '../database';

/**
 * Lazy singleton MySQL pool + Drizzle handle for SvelteKit route handlers.
 * Services and tests construct their own AppDatabase; routes use this to
 * avoid opening a connection per request.
 */

let pool: mysql.Pool | null = null;
let database: AppDatabase | null = null;

export function getAppDatabase(): AppDatabase {
	if (database) return database;
	const url = process.env.DATABASE_URL;
	if (!url) {
		throw new Error('DATABASE_URL is required for database-backed routes');
	}
	pool = mysql.createPool({
		uri: url,
		timezone: 'Z',
		waitForConnections: true,
		connectionLimit: 10
	});
	database = drizzle({ client: pool });
	return database;
}

export async function closeAppDatabase(): Promise<void> {
	if (pool) {
		await pool.end();
	}
	pool = null;
	database = null;
}
