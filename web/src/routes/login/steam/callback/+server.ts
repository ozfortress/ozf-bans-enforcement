import { redirect } from '@sveltejs/kit';
import { CSRF_COOKIE_NAME } from '../../../../lib/server/auth/cookies';
import {
	clearOpenIdStateCookie,
	getAuthRuntimeConfig,
	getClientIp,
	getRuntimeAuthService,
	readOpenIdStateCookie,
	readSessionToken,
	setSessionCookie,
	steamReturnTo
} from '../../../../lib/server/auth/http';
import { ConfigError } from '../../../../lib/server/errors';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const { cookies, url } = event;
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const stateInfo = readOpenIdStateCookie(cookies, runtime);
	clearOpenIdStateCookie(cookies, runtime);

	const stateValues = url.searchParams.getAll('state');
	const queryState = stateValues.length === 1 ? stateValues[0] : null;
	if (!stateInfo || queryState !== stateInfo.state) {
		throw redirect(303, '/login?error=steam_failed');
	}

	try {
		const result = await auth.loginWithSteam({
			params: url.searchParams,
			returnTo: steamReturnTo(runtime, url),
			state: stateInfo.state,
			ip: getClientIp(event),
			previousToken: readSessionToken(cookies)
		});
		setSessionCookie(cookies, result.token, result.expiresAt, runtime);
		cookies.delete(CSRF_COOKIE_NAME, {
			path: '/',
			httpOnly: true,
			secure: runtime.secureCookies,
			sameSite: 'lax'
		});
		throw redirect(303, '/account');
	} catch (error) {
		if (error instanceof ConfigError) {
			throw redirect(303, '/login?error=steam_failed');
		}
		throw error;
	}
};
