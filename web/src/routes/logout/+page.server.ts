import { fail, redirect } from '@sveltejs/kit';
import { CSRF_COOKIE_NAME } from '../../lib/server/auth/cookies';
import {
	clearSessionCookie,
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	readSessionToken,
	verifyFormSubmission
} from '../../lib/server/auth/http';
import type { Actions } from './$types';

export const actions: Actions = {
	default: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, { error: 'Request could not be verified.', code: csrfError.code });
		}

		const auth = getRuntimeAuthService();
		await auth.logout(readSessionToken(event.cookies));
		clearSessionCookie(event.cookies, runtime);
		event.cookies.delete(CSRF_COOKIE_NAME, {
			path: '/',
			httpOnly: true,
			secure: runtime.secureCookies,
			sameSite: 'lax'
		});
		throw redirect(303, '/login?notice=logged_out');
	}
};
