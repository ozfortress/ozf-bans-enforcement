import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';

export type WebhookFaultMode =
	| 'ok'
	| 'error400'
	| 'error500'
	| 'rate_limit'
	| 'malformed'
	| 'timeout';

export interface RecordedWebhookRequest {
	id: number;
	method: string;
	path: string;
	headers: Record<string, string | string[] | undefined>;
	body: string;
	receivedAt: string;
	fault: WebhookFaultMode;
	aborted: boolean;
	completed: boolean;
}

export interface FakeWebhookServerOptions {
	host?: string;
	port?: number;
	defaultMode?: WebhookFaultMode;
	retryAfterSeconds?: number;
}

export interface FakeWebhookServer {
	/** Base URL suitable for Discord/Slack-style webhook POSTs. */
	url: string;
	/** Base URL for control endpoints (/__control/mode, /__control/reset, ...). */
	controlUrl: string;
	port: number;
	readonly mode: WebhookFaultMode;
	setMode(mode: WebhookFaultMode): void;
	requests(): RecordedWebhookRequest[];
	/** Resolves with the next incoming webhook request (no polling or sleeps). */
	waitForRequest(): Promise<RecordedWebhookRequest>;
	reset(): void;
	close(): Promise<void>;
}

const FAULT_MODES: readonly WebhookFaultMode[] = [
	'ok',
	'error400',
	'error500',
	'rate_limit',
	'malformed',
	'timeout'
];

export function isWebhookFaultMode(value: unknown): value is WebhookFaultMode {
	return typeof value === 'string' && (FAULT_MODES as readonly string[]).includes(value);
}

function readBody(req: IncomingMessage): Promise<string> {
	return new Promise((resolve) => {
		let body = '';
		req.setEncoding('utf8');
		req.on('data', (chunk: string) => {
			body += chunk;
		});
		req.on('end', () => resolve(body));
		req.on('error', () => resolve(body));
	});
}

function sendJson(res: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'content-type': 'application/json',
		'content-length': String(Buffer.byteLength(body)),
		...headers
	});
	res.end(body);
}

export async function createFakeWebhookServer(
	options: FakeWebhookServerOptions = {}
): Promise<FakeWebhookServer> {
	const listenHost = options.host ?? '127.0.0.1';
	const requestedPort = options.port ?? 0;
	const retryAfterSeconds = options.retryAfterSeconds ?? 1;

	let currentMode: WebhookFaultMode = options.defaultMode ?? 'ok';
	let nextId = 1;
	const recorded: RecordedWebhookRequest[] = [];
	const waiters: Array<(request: RecordedWebhookRequest) => void> = [];
	const pendingResponses = new Set<ServerResponse>();
	const sockets = new Set<import('node:net').Socket>();

	function notify(request: RecordedWebhookRequest): void {
		for (const waiter of waiters.splice(0)) waiter(request);
	}

	const server = createServer((req, res) => {
		void (async () => {
			const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

			if (req.method === 'GET' && url.pathname === '/__health') {
				sendJson(res, 200, { ok: true, mode: currentMode });
				return;
			}

			if (req.method === 'GET' && url.pathname === '/__control/state') {
				sendJson(res, 200, { mode: currentMode, requests: recorded });
				return;
			}

			if (req.method === 'GET' && url.pathname === '/__control/requests') {
				sendJson(res, 200, recorded);
				return;
			}

			if (req.method === 'POST' && url.pathname === '/__control/mode') {
				const body = await readBody(req);
				let requested: unknown = url.searchParams.get('mode');
				if (body.trim() !== '') {
					try {
						requested = (JSON.parse(body) as { mode?: unknown }).mode;
					} catch {
						sendJson(res, 400, { error: 'invalid_json' });
						return;
					}
				}
				if (!isWebhookFaultMode(requested)) {
					sendJson(res, 400, { error: 'invalid_mode', allowed: FAULT_MODES });
					return;
				}
				applyMode(requested);
				sendJson(res, 200, { mode: currentMode });
				return;
			}

			if (req.method === 'POST' && url.pathname === '/__control/reset') {
				resetState();
				sendJson(res, 200, { ok: true, mode: currentMode });
				return;
			}

			if (req.method !== 'POST') {
				sendJson(res, 404, { error: 'not_found' });
				return;
			}

			// Everything else (including /api/webhooks/* and /slack/*) is a webhook sink.
			const body = await readBody(req);
			const record: RecordedWebhookRequest = {
				id: nextId++,
				method: req.method ?? 'POST',
				path: url.pathname,
				headers: { ...req.headers },
				body,
				receivedAt: new Date().toISOString(),
				fault: currentMode,
				aborted: false,
				completed: false
			};
			recorded.push(record);
			res.on('close', () => {
				if (!res.writableEnded) record.aborted = true;
				pendingResponses.delete(res);
				notify(record);
			});
			notify(record);

			switch (currentMode) {
				case 'ok':
					res.writeHead(204);
					res.end();
					record.completed = true;
					break;
				case 'error400':
					record.completed = true;
					sendJson(res, 400, { message: 'synthetic bad request', code: 50035 });
					break;
				case 'error500':
					record.completed = true;
					sendJson(res, 500, { message: 'synthetic internal error', code: 0 });
					break;
				case 'rate_limit':
					record.completed = true;
					sendJson(
						res,
						429,
						{
							message: 'You are being rate limited.',
							retry_after: retryAfterSeconds,
							global: false
						},
						{ 'retry-after': String(retryAfterSeconds) }
					);
					break;
				case 'malformed':
					record.completed = true;
					res.writeHead(200, { 'content-type': 'application/json' });
					res.end('{"id": "synthetic-malformed"');
					break;
				case 'timeout':
					// Deliberately hold the connection open until the client aborts or the
					// server is reset/closed. Tests must never wait in real time for this.
					pendingResponses.add(res);
					break;
			}
		})();
	});

	server.on('connection', (socket) => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(requestedPort, listenHost, () => {
			server.off('error', reject);
			resolve();
		});
	});

	const address = server.address();
	const actualPort = typeof address === 'object' && address !== null ? address.port : requestedPort;
	const urlHost = listenHost === '0.0.0.0' || listenHost === '::' ? '127.0.0.1' : listenHost;
	const baseUrl = `http://${urlHost}:${actualPort}`;

	function applyMode(mode: WebhookFaultMode): void {
		currentMode = mode;
	}

	function resetState(): void {
		recorded.length = 0;
		currentMode = 'ok';
		for (const res of pendingResponses) res.destroy();
		pendingResponses.clear();
	}

	async function close(): Promise<void> {
		for (const res of pendingResponses) res.destroy();
		pendingResponses.clear();
		for (const socket of sockets) socket.destroy();
		sockets.clear();
		await new Promise<void>((resolve, reject) => {
			server.close((error) => (error ? reject(error) : resolve()));
		});
	}

	return {
		url: baseUrl,
		controlUrl: `${baseUrl}/__control`,
		port: actualPort,
		get mode() {
			return currentMode;
		},
		setMode: applyMode,
		requests: () => recorded,
		waitForRequest: () =>
			new Promise<RecordedWebhookRequest>((resolve) => {
				waiters.push(resolve);
			}),
		reset: resetState,
		close
	};
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;

if (isMain) {
	const host = process.env.FAKE_WEBHOOK_HOST ?? process.env.FAKE_DISCORD_HOST ?? '0.0.0.0';
	const port = Number(process.env.FAKE_WEBHOOK_PORT ?? process.env.FAKE_DISCORD_PORT ?? '8080');
	createFakeWebhookServer({ host, port })
		.then((instance) => {
			process.stdout.write(`fake webhook server listening on ${instance.url}\n`);
			const shutdown = () => {
				void instance.close().finally(() => process.exit(0));
			};
			process.on('SIGTERM', shutdown);
			process.on('SIGINT', shutdown);
		})
		.catch((error: unknown) => {
			process.stderr.write(`fake webhook server failed to start: ${String(error)}\n`);
			process.exit(1);
		});
}
