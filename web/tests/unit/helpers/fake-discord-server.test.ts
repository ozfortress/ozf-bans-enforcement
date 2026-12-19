import { describe, expect, it } from 'vitest';
import { createFakeWebhookServer, isWebhookFaultMode } from '../../servers/fake-discord-server';

describe('fake Discord/webhook server helpers', () => {
	it('validates fault mode names', () => {
		expect(isWebhookFaultMode('ok')).toBe(true);
		expect(isWebhookFaultMode('timeout')).toBe(true);
		expect(isWebhookFaultMode('explode')).toBe(false);
	});

	it('accepts a Discord webhook with 204 and records the request', async () => {
		const server = await createFakeWebhookServer();
		try {
			const response = await fetch(`${server.url}/api/webhooks/123/synthetic-token`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ content: 'synthetic hello' })
			});
			expect(response.status).toBe(204);
			const requests = server.requests();
			expect(requests).toHaveLength(1);
			expect(requests[0]).toMatchObject({
				method: 'POST',
				path: '/api/webhooks/123/synthetic-token',
				fault: 'ok',
				completed: true
			});
			expect(requests[0].body).toContain('synthetic hello');
		} finally {
			await server.close();
		}
	});

	it('injects 500 and 400 responses for slash and Discord style endpoints', async () => {
		const server = await createFakeWebhookServer({ defaultMode: 'error500' });
		try {
			const failed = await fetch(`${server.url}/api/webhooks/1/synthetic`, { method: 'POST', body: '{}' });
			expect(failed.status).toBe(500);
			expect(await failed.json()).toMatchObject({ message: 'synthetic internal error' });

			server.setMode('error400');
			const bad = await fetch(`${server.url}/slack/webhooks/2/synthetic`, { method: 'POST', body: '{}' });
			expect(bad.status).toBe(400);
			expect(server.requests().map((r) => r.fault)).toEqual(['error500', 'error400']);
		} finally {
			await server.close();
		}
	});

	it('injects 429 with Retry-After and malformed JSON', async () => {
		const server = await createFakeWebhookServer({ retryAfterSeconds: 3 });
		try {
			server.setMode('rate_limit');
			const limited = await fetch(`${server.url}/api/webhooks/1/synthetic`, { method: 'POST', body: '{}' });
			expect(limited.status).toBe(429);
			expect(limited.headers.get('retry-after')).toBe('3');
			expect(await limited.json()).toMatchObject({ retry_after: 3, global: false });

			server.setMode('malformed');
			const malformed = await fetch(`${server.url}/api/webhooks/1/synthetic`, { method: 'POST', body: '{}' });
			expect(malformed.status).toBe(200);
			expect(() => JSON.parse('{"id": "synthetic-malformed"')).toThrow();
			expect(await malformed.text()).toBe('{"id": "synthetic-malformed"');
		} finally {
			await server.close();
		}
	});

	it('holds a timeout response until the client aborts (no real wait)', async () => {
		const server = await createFakeWebhookServer({ defaultMode: 'timeout' });
		try {
			const pendingRequest = server.waitForRequest();
			const controller = new AbortController();
			const settled = fetch(`${server.url}/api/webhooks/1/synthetic`, {
				method: 'POST',
				body: '{"content":"timeout"}',
				signal: controller.signal
			}).then(
				() => ({ ok: true as const }),
				(error: unknown) => ({ ok: false as const, error })
			);

			const received = await pendingRequest;
			expect(received.fault).toBe('timeout');
			expect(received.completed).toBe(false);

			controller.abort();
			const outcome = await settled;
			expect(outcome.ok).toBe(false);
			if (!outcome.ok) expect(outcome.error).toBeInstanceOf(Error);
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(received.completed).toBe(false);
			expect(server.requests()[0]).toMatchObject({ fault: 'timeout', completed: false });
		} finally {
			await server.close();
		}
	});

	it('exposes control endpoints for mode, health, reset, and request listing', async () => {
		const server = await createFakeWebhookServer();
		try {
			const health = await fetch(`${server.url}/__health`);
			expect(await health.json()).toEqual({ ok: true, mode: 'ok' });

			const set = await fetch(`${server.controlUrl}/mode`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ mode: 'error500' })
			});
			expect(set.status).toBe(200);
			expect(server.mode).toBe('error500');

			const invalid = await fetch(`${server.controlUrl}/mode?mode=explode`, { method: 'POST' });
			expect(invalid.status).toBe(400);

			await fetch(`${server.url}/api/webhooks/1/synthetic`, { method: 'POST', body: '{}' });
			const listed = await fetch(`${server.controlUrl}/requests`);
			expect(((await listed.json()) as unknown[]).length).toBe(1);

			const reset = await fetch(`${server.controlUrl}/reset`, { method: 'POST' });
			expect(reset.status).toBe(200);
			expect(server.requests()).toHaveLength(0);
			expect(server.mode).toBe('ok');
		} finally {
			await server.close();
		}
	});
});
