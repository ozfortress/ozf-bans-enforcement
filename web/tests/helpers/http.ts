import type { Clock } from './clock';

export type HttpFault =
	| { kind: 'timeout' }
	| { kind: 'network'; message?: string }
	| {
			kind: 'response';
			status: number;
			body?: string;
			headers?: Record<string, string>;
			malformedJson?: boolean;
	  };

export type HttpFaultCode = 'ETIMEDOUT' | 'ENETWORK' | 'EFAIL';

export class HttpFaultError extends Error {
	readonly code: HttpFaultCode;
	readonly status?: number;

	constructor(code: HttpFaultCode, message: string, status?: number) {
		super(message);
		this.name = 'HttpFaultError';
		this.code = code;
		this.status = status;
	}
}

export interface HttpClient {
	fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export interface HttpCall {
	url: string;
	method: string;
	body: string | null;
	headers: Record<string, string>;
}

function toUrlString(input: string | URL | Request): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
	const record: Record<string, string> = {};
	if (!headers) return record;
	new Headers(headers).forEach((value, key) => {
		record[key] = value;
	});
	return record;
}

/**
 * In-memory HTTP client with queued responses and fault injection.
 * A 'timeout' fault rejects immediately with code ETIMEDOUT using the injected
 * clock for observability, so tests never wait in real time.
 */
export class FakeHttpClient implements HttpClient {
	readonly calls: HttpCall[] = [];
	private readonly faults: HttpFault[] = [];
	private readonly responses: Response[] = [];

	constructor(private readonly clock?: Clock) {}

	enqueueFault(fault: HttpFault): void {
		this.faults.push(fault);
	}

	enqueueResponse(response: Response | { status: number; body?: string; headers?: Record<string, string> }): void {
		if (response instanceof Response) {
			this.responses.push(response);
			return;
		}
		this.responses.push(
			new Response(response.body ?? null, {
				status: response.status,
				headers: response.headers
			})
		);
	}

	async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
		const url = toUrlString(input);
		const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
		const body =
			init && 'body' in init && init.body != null
				? typeof init.body === 'string'
					? init.body
					: String(init.body)
				: null;
		this.calls.push({ url, method, body, headers: headersToRecord(init?.headers) });

		const fault = this.faults.shift();
		if (fault) {
			if (fault.kind === 'timeout') {
				const message = `injected timeout at ${this.clock?.now().toISOString() ?? 'fixed-clock'}`;
				throw new HttpFaultError('ETIMEDOUT', message);
			}
			if (fault.kind === 'network') {
				throw new HttpFaultError('ENETWORK', fault.message ?? 'injected network failure');
			}
			if (fault.malformedJson) {
				return new Response('{"id": "synthetic-malformed"', {
					status: fault.status,
					headers: { 'content-type': 'application/json', ...fault.headers }
				});
			}
			return new Response(fault.body ?? null, {
				status: fault.status,
				headers: fault.headers
			});
		}

		const response = this.responses.shift();
		if (response) return response;
		return new Response(null, { status: 204 });
	}
}

/** Thin injectable wrapper around the platform fetch implementation. */
export function createFetchHttpClient(impl: typeof fetch = fetch): HttpClient {
	return {
		fetch: (input, init) => impl(input, init)
	};
}

export const platformHttpClient: HttpClient = createFetchHttpClient();
