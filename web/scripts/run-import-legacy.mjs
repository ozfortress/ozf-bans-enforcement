#!/usr/bin/env node
// Loads scripts/import-legacy.ts through the already-installed Vite dev server
// transformer so no extra TypeScript runner dependency is required.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(scriptDir, '..');

const server = await createServer({
	root: webDir,
	configFile: false,
	appType: 'custom',
	logLevel: 'error',
	server: { middlewareMode: true }
});

try {
	const module = await server.ssrLoadModule('/scripts/import-legacy.ts');
	const code = await module.runCli(process.argv.slice(2));
	process.exitCode = code;
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	process.stderr.write(`${JSON.stringify({ ok: false, error: message })}\n`);
	process.exitCode = 1;
} finally {
	await server.close();
}
