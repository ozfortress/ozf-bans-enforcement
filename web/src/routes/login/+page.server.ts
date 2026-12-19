import { fail, redirect } from '@sveltejs/kit';
import {
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getClientIp,
	getRuntimeAuthService,
	readSessionToken,
	safeRedirectTarget,
	setRetryAfterHeader,
	setSessionCookie,
	verifyFormSubmission
} from '../../lib/server/auth/http';
import { CSRF_COOKIE_NAME } from '../../lib/server/auth/cookies';
import { ConfigError } from '../../lib/server/errors';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	if (token) {
		const session = await auth.getSession(token);
		if (session) {
			throw redirect(303, safeRedirectTarget(url.searchParams.get('redirect'), '/account'));
		}
	}
	const settings = await auth.getAuthSettings();
	const csrfToken = ensureCsrfCookie(cookies, runtime);
	return {
		csrfToken,
		normalLogin: settings.normalLogin,
		steamLogin: settings.steamLogin,
		redirect: safeRedirectTarget(url.searchParams.get('redirect'), '/account'),
		error: url.searchParams.get('error'),
		notice: url.searchParams.get('notice')
	};
};

export const actions: Actions = {
	default: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, { error: 'Request could not be verified.', code: csrfError.code });
		}

		const username = String(formData.get('username') ?? '');
		const password = String(formData.get('password') ?? '');
		const remember = formData.get('remember') !== null;
		const redirectTarget = safeRedirectTarget(formData.get('redirect'), '/account');
		const auth = getRuntimeAuthService();

		try {
			const result = await auth.loginWithPassword({
				username,
				password,
				remember,
				ip: getClientIp(event),
				previousToken: readSessionToken(event.cookies)
			});
			setSessionCookie(event.cookies, result.token, result.expiresAt, runtime);
			event.cookies.delete(CSRF_COOKIE_NAME, {
				path: '/',
				httpOnly: true,
				secure: runtime.secureCookies,
				sameSite: 'lax'
			});
			throw redirect(303, redirectTarget);
		} catch (error) {
			if (error instanceof ConfigError) {
				setRetryAfterHeader(event, error);
				const message =
					error.code === 'auth.locked'
						? 'Too many failed attempts. Please try again later.'
						: error.code === 'auth.login_disabled'
							? 'Password login is disabled.'
							: error.code === 'auth.rate_limited'
								? 'Too many attempts. Please try again later.'
								: 'Invalid username or password.';
				return fail(error.status, { error: message, code: error.code });
			}
			throw error;
		}
	}
};
