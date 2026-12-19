#!/usr/bin/env node
// Loads the synthetic legacy fixture into the Docker test MariaDB.
// Usage: pnpm --dir web test:fixture:load
// Env overrides: TEST_MARIADB_HOST (127.0.0.1), TEST_MARIADB_PORT (13306),
// TEST_MARIADB_USER (root), TEST_MARIADB_PASSWORD (test-root-password).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, '../fixtures/legacy-sample.sql');

const host = process.env.TEST_MARIADB_HOST ?? '127.0.0.1';
const port = Number(process.env.TEST_MARIADB_PORT ?? '13306');
const user = process.env.TEST_MARIADB_USER ?? 'root';
const password = process.env.TEST_MARIADB_PASSWORD ?? 'test-root-password';

const sql = readFileSync(fixturePath, 'utf8');
let connection;
try {
	connection = await mysql.createConnection({
		host,
		port,
		user,
		password,
		multipleStatements: true
	});
	await connection.query(sql);
	const [tables] = await connection.query(
		"SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'sourcebans_legacy' ORDER BY table_name"
	);
	const counts = {};
	for (const { name } of tables) {
		const [rows] = await connection.query(`SELECT COUNT(*) AS n FROM \`sourcebans_legacy\`.\`${name}\``);
		counts[name] = Number(rows[0].n);
	}
	console.log(
		JSON.stringify(
			{
				ok: true,
				fixture: 'web/tests/fixtures/legacy-sample.sql',
				database: 'sourcebans_legacy',
				host,
				port,
				tableCount: tables.length,
				rowCounts: counts
			},
			null,
			2
		)
	);
} catch (error) {
	console.error(`fixture load failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
} finally {
	if (connection) await connection.end();
}
