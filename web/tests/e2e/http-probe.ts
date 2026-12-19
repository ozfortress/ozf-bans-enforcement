import http from 'node:http';

/**
 * Minimal raw HTTP client used by E2E regression tests that need a specific
 * loopback source address or exact response headers/status without browser
 * cookies or redirect following. It talks to the real built preview server.
 */

export interface ProbeRequestOptions {
	path: string;
	method?: string;
	localAddress?: string;
	headers?: Record<string, string>;
	body?: string;
}

export interface ProbeResponse {
	status: number;
	headers: http.IncomingHttpHeaders;
	setCookies: string[];
	body: string;
}

export interface HttpProbe {
	request(options: ProbeRequestOptions): Promise<ProbeResponse>;
}

export function createHttpProbe(baseURL: string): HttpProbe {
	const url = new URL(baseURL);
	const hostname = url.hostname;
	const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));

	return {
		request(options) {
			return new Promise<ProbeResponse>((resolve, reject) => {
				const headers: Record<string, string> = {
					accept: 'text/html',
					...(options.headers ?? {})
				};
				if (options.body !== undefined) {
					headers['content-length'] = String(Buffer.byteLength(options.body, 'utf8'));
				}
				const req = http.request(
					{
						hostname,
						port,
						path: options.path,
						method: options.method ?? 'GET',
						localAddress: options.localAddress,
						headers,
						agent: false
					},
					(res) => {
						const chunks: Buffer[] = [];
						res.on('data', (chunk: Buffer) => chunks.push(chunk));
						res.on('end', () => {
							const rawSetCookie = res.headers['set-cookie'];
							resolve({
								status: res.statusCode ?? 0,
								headers: res.headers,
								setCookies: Array.isArray(rawSetCookie)
									? rawSetCookie
									: rawSetCookie
										? [rawSetCookie]
										: [],
								body: Buffer.concat(chunks).toString('utf8')
							});
						});
					}
				);
				req.on('error', reject);
				if (options.body !== undefined) req.write(options.body);
				req.end();
			});
		}
	};
}

export function extractCsrfCookie(setCookies: readonly string[]): string | undefined {
	for (const cookie of setCookies) {
		const match = /^(ozf_csrf=[^;]+)/.exec(cookie);
		if (match) return match[1];
	}
	return undefined;
}

export function extractCsrfToken(html: string): string | null {
	const forward = /name="csrf_token"[^>]*value="([^"]*)"/.exec(html);
	if (forward) return forward[1];
	const reverse = /value="([^"]*)"[^>]*name="csrf_token"/.exec(html);
	return reverse?.[1] ?? null;
}

export function encodeForm(fields: Record<string, string>): string {
	return new URLSearchParams(fields).toString();
}
