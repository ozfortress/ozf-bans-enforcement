import { runLegacyImport } from '../src/lib/server/importer';
import { redactErrorSummary } from '../src/lib/server/importer/mapping';

interface CliOptions {
	legacyUrl?: string;
	source?: string;
	targetUrl?: string;
	dryRun: boolean;
	force: boolean;
	legacyDemoDir?: string;
	uploadDir?: string;
	help: boolean;
}

const TEST_MARIADB_PORT = process.env.TEST_MARIADB_PORT ?? '13306';
const TEST_DEFAULT_LEGACY_BASE = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_MARIADB_PORT}/sourcebans_legacy`;
const TEST_DEFAULT_TARGET_URL = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_MARIADB_PORT}/ozf_bans_test`;

function parseArgs(argv: readonly string[]): CliOptions {
	const options: CliOptions = { dryRun: false, force: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		const next = (): string => {
			const value = argv[index + 1];
			if (!value) throw new Error(`missing value for ${arg}`);
			index += 1;
			return value;
		};
		switch (arg) {
			case '--source':
				options.source = next();
				break;
			case '--legacy-url':
			case '--legacy-database-url':
				options.legacyUrl = next();
				break;
			case '--target':
			case '--target-url':
				options.targetUrl = next();
				break;
			case '--dry-run':
				options.dryRun = true;
				break;
			case '--force':
				options.force = true;
				break;
			case '--legacy-demo-dir':
				options.legacyDemoDir = next();
				break;
			case '--upload-dir':
				options.uploadDir = next();
				break;
			case '--help':
			case '-h':
				options.help = true;
				break;
			default:
				if (arg.startsWith('--source=')) options.source = arg.slice('--source='.length);
				else if (arg.startsWith('--target=')) options.targetUrl = arg.slice('--target='.length);
				else if (arg.startsWith('--legacy-url=')) options.legacyUrl = arg.slice('--legacy-url='.length);
				else throw new Error(`unknown argument: ${arg}`);
		}
	}
	return options;
}

function resolveLegacyUrl(options: CliOptions): string | undefined {
	if (options.legacyUrl) return options.legacyUrl;
	const envUrl = process.env.LEGACY_DATABASE_URL;
	if (options.source) {
		if (/^mysql:\/\//i.test(options.source)) return options.source;
		if (envUrl) {
			try {
				const parsed = new URL(envUrl);
				parsed.pathname = `/${options.source}`;
				return parsed.toString();
			} catch {
				// Fall through to the local test default.
			}
		}
		if (/^[A-Za-z0-9_]+$/.test(options.source)) {
			return TEST_DEFAULT_LEGACY_BASE.replace(/\/[^/]+$/, `/${options.source}`);
		}
		throw new Error('--source must be a database name or mysql:// URL');
	}
	return envUrl;
}

function resolveTargetUrl(options: CliOptions): string | undefined {
	if (options.targetUrl) return options.targetUrl;
	if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
	if (options.source || options.legacyUrl) return TEST_DEFAULT_TARGET_URL;
	return undefined;
}

const HELP = `Usage: pnpm --dir web import:legacy [options]
Reads a Sourcebans++ database (LEGACY_DATABASE_URL or --source) and imports it
into the clean schema (DATABASE_URL or --target).

Options:
  --source <db|url>        Legacy database name or mysql:// URL
  --legacy-url <url>       Legacy database URL (overrides --source)
  --target <url>           Target clean database URL
  --dry-run                Run all mapping/validation in a rolled-back transaction
  --force                  Re-import even when a completed migration run exists
  --legacy-demo-dir <dir>  Directory containing legacy demo files
  --upload-dir <dir>       Destination directory for copied legacy demos
  --help                   Show this help

The command prints one JSON document with the reconciliation report. Secrets,
emails, password hashes, IP addresses and database URLs are never printed.
`;

export async function runCli(argv: readonly string[]): Promise<number> {
	try {
		const options = parseArgs(argv);
		if (options.help) {
			process.stdout.write(HELP);
			return 0;
		}
		const legacyDatabaseUrl = resolveLegacyUrl(options);
		const targetDatabaseUrl = resolveTargetUrl(options);
		const result = await runLegacyImport({
			...(legacyDatabaseUrl ? { legacyDatabaseUrl } : {}),
			...(targetDatabaseUrl ? { targetDatabaseUrl } : {}),
			dryRun: options.dryRun,
			force: options.force,
			...(options.legacyDemoDir ? { legacyDemoDir: options.legacyDemoDir } : {}),
			...(options.uploadDir ? { uploadDir: options.uploadDir } : {}),
			logger: (message) => process.stderr.write(`${message}\n`)
		});
		process.stdout.write(`${JSON.stringify(result)}\n`);
		return 0;
	} catch (error) {
		process.stderr.write(
			`${JSON.stringify({ ok: false, error: redactErrorSummary(error) })}\n`
		);
		return 1;
	}
}

const entry = process.argv[1] ?? '';
if (entry.endsWith('import-legacy.ts') || entry.endsWith('import-legacy')) {
	void runCli(process.argv.slice(2)).then((code) => {
		process.exitCode = code;
	});
}
