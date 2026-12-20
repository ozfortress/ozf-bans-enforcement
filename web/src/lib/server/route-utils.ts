import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import type { SessionInfo } from './auth/auth-service';
import {
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	readSessionToken,
	verifyFormSubmission,
	type AuthRuntimeConfig
} from './auth/http';
import { ConfigError } from './errors';
import { ValidationError } from './domain/errors';

export async function loadAdminSession(event: RequestEvent): Promise<SessionInfo> {
	const auth = getRuntimeAuthService();
	const token = readSessionToken(event.cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(event.url.pathname + event.url.search)}`);
	}
	return session;
}

export function csrfFor(event: RequestEvent, cookies = event.cookies): string {
	return ensureCsrfCookie(cookies, getAuthRuntimeConfig());
}

export async function readAdminAction(
	event: RequestEvent
): Promise<
	| { ok: true; formData: FormData; session: SessionInfo }
	| { ok: false; response: ReturnType<typeof fail> }
> {
	const runtime: AuthRuntimeConfig = getAuthRuntimeConfig();
	const formData = await event.request.formData();
	const csrfError = verifyFormSubmission(event, formData, runtime);
	if (csrfError) {
		return {
			ok: false,
			response: fail(csrfError.status, {
				error: 'Request could not be verified.',
				code: csrfError.code
			})
		};
	}
	const auth = getRuntimeAuthService();
	const token = readSessionToken(event.cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		return {
			ok: false,
			response: fail(401, { error: 'Please log in again.', code: 'auth.unauthorized' })
		};
	}
	return { ok: true, formData, session };
}

export function actionFailure(caught: unknown, action: string) {
	if (caught instanceof ConfigError) {
		return fail(caught.status, { error: caught.message, code: caught.code, action });
	}
	if (caught instanceof ValidationError) {
		return fail(400, { error: caught.message, code: caught.code, action });
	}
	throw caught;
}

export function throwRouteError(caught: unknown): never {
	if (caught instanceof ConfigError) {
		if (caught.status === 403) throw error(403, 'Forbidden');
		if (caught.status === 404) throw error(404, caught.message);
		if (caught.status === 400) throw error(400, caught.message);
	}
	if (caught instanceof ValidationError) throw error(400, caught.message);
	throw caught;
}

export function optionalString(formData: FormData, name: string): string | undefined {
	if (!formData.has(name)) return undefined;
	const value = formData.get(name);
	return typeof value === 'string' ? value : '';
}

export function stringField(formData: FormData, name: string): string {
	const value = formData.get(name);
	return typeof value === 'string' ? value : '';
}

export function checkbox(formData: FormData, name: string): boolean {
	const value = formData.get(name);
	return value === '1' || value === 'true' || value === 'on';
}
