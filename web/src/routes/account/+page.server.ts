import { fail, redirect } from '@sveltejs/kit';
import { CSRF_COOKIE_NAME } from '../../lib/server/auth/cookies';
import {
	clearSessionCookie,
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	readSessionToken,
	verifyFormSubmission
} from '../../lib/server/auth/http';
import { hasCapability, listCapabilityGroups } from '../../lib/server/auth/capabilities';
import { ConfigError } from '../../lib/server/errors';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname)}`);
	}
	const csrfToken = ensureCsrfCookie(cookies, runtime);
	return {
		csrfToken,
		profile: session.profile,
		capabilityGroups: listCapabilityGroups(),
		menu: {
			owner: session.profile.isOwner,
			settings: hasCapability(session.profile, 'settings.manage')
		}
	};
};

export const actions: Actions = {
	changeEmail: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, { error: 'Request could not be verified.', code: csrfError.code });
		}
		const auth = getRuntimeAuthService();
		const token = readSessionToken(event.cookies);
		const session = token ? await auth.getSession(token) : null;
		if (!session) {
			return fail(401, { error: 'Please log in again.', code: 'auth.unauthorized' });
		}
		try {
			await auth.changeEmail({
				adminId: session.profile.id,
				currentPassword: String(formData.get('current_password') ?? ''),
				newEmail: String(formData.get('email') ?? '')
			});
			return { success: 'Email address updated.', action: 'email' as const };
		} catch (error) {
			if (error instanceof ConfigError) {
				return fail(error.status, { error: error.message, code: error.code, action: 'email' as const });
			}
			throw error;
		}
	},
	changePassword: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, { error: 'Request could not be verified.', code: csrfError.code });
		}
		const auth = getRuntimeAuthService();
		const token = readSessionToken(event.cookies);
		const session = token ? await auth.getSession(token) : null;
		if (!session) {
			return fail(401, { error: 'Please log in again.', code: 'auth.unauthorized' });
		}
		try {
			await auth.changePassword({
				adminId: session.profile.id,
				currentPassword: String(formData.get('current_password') ?? ''),
				newPassword: String(formData.get('new_password') ?? ''),
				confirmPassword: String(formData.get('confirm_password') ?? '')
			});
			clearSessionCookie(event.cookies, runtime);
			event.cookies.delete(CSRF_COOKIE_NAME, {
				path: '/',
				httpOnly: true,
				secure: runtime.secureCookies,
				sameSite: 'lax'
			});
			throw redirect(303, '/login?notice=password_changed');
		} catch (error) {
			if (error instanceof ConfigError) {
				return fail(error.status, { error: error.message, code: error.code, action: 'password' as const });
			}
			throw error;
		}
	}
};
