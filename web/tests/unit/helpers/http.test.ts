import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../helpers/clock';
import { FakeHttpClient, HttpFaultError, createFetchHttpClient } from '../../helpers/http';

describe('FakeHttpClient', () => {
	it('records calls and returns queued responses', async () => {
		const client = new FakeHttpClient();
		client.enqueueResponse({ status: 201, body: '{"ok":true}', headers: { 'content-type': 'application/json' } });
		const response = await client.fetch('https://example.test/hook', {
			method: 'POST',
			body: '{"content":"synthetic"}',
			headers: { 'x-test': '1' }
		});
		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ ok: true });
		expect(client.calls).toHaveLength(1);
		expect(client.calls[0]).toMatchObject({
			url: 'https://example.test/hook',
			method: 'POST',
			body: '{"content":"synthetic"}'
		});
		expect(client.calls[0].headers['x-test']).toBe('1');
	});

	it('injects a timeout fault immediately without real waiting', async () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const client = new FakeHttpClient(clock);
		client.enqueueFault({ kind: 'timeout' });
		const startedMs = clock.nowMs();
		const error = await client.fetch('https://example.test/hook').then(
			() => null,
			(caught: unknown) => caught
		);
		expect(error).toBeInstanceOf(HttpFaultError);
		expect((error as HttpFaultError).code).toBe('ETIMEDOUT');
		expect((error as HttpFaultError).message).toContain('2026-12-19T00:00:00.000Z');
		expect(clock.nowMs()).toBe(startedMs);
	});

	it('injects network, HTTP status, and malformed JSON faults', async () => {
		const client = new FakeHttpClient();
		client.enqueueFault({ kind: 'network', message: 'synthetic reset' });
		const networkError = await client.fetch('https://example.test/hook').then(
			() => null,
			(caught: unknown) => caught
		);
		expect(networkError).toBeInstanceOf(HttpFaultError);
		expect((networkError as HttpFaultError).code).toBe('ENETWORK');

		client.enqueueFault({ kind: 'response', status: 500, body: '{"message":"synthetic"}' });
		const failed = await client.fetch('https://example.test/hook');
		expect(failed.status).toBe(500);

		client.enqueueFault({ kind: 'response', status: 200, malformedJson: true });
		const malformed = await client.fetch('https://example.test/hook');
		const malformedText = await malformed.text();
		expect(() => JSON.parse(malformedText)).toThrow();
	});

	it('wraps a fetch implementation for injection', async () => {
		const fakeFetch = async () => new Response(null, { status: 204 });
		const client = createFetchHttpClient(fakeFetch as typeof fetch);
		const response = await client.fetch('https://example.test/hook', { method: 'POST' });
		expect(response.status).toBe(204);
	});
});
