import { fail, redirect } from '@sveltejs/kit';
import {
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getClientIp,
	getRuntimeAuthService,
	setRetryAfterHeader,
	verifyFormSubmission
} from '../../lib/server/auth/http';
import { GENERIC_PASSWORD_RESET_MESSAGE } from '../../lib/server/auth/auth-service';
import { getRuntimeMailService } from '../../lib/server/mail/runtime';
import { ConfigError } from '../../lib/server/errors';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const settings = await auth.getAuthSettings();
	const csrfToken = ensureCsrfCookie(cookies, runtime);
	let smtpConfigured = false;
	try {
		smtpConfigured = (await getRuntimeMailService(process.env).getStatus()).configured;
	} catch {
		smtpConfigured = false;
	}
	return {
		csrfToken,
		normalLogin: settings.normalLogin,
		smtpConfigured,
		token: url.searchParams.get('token') ?? '',
		error: url.searchParams.get('error')
	};
};

export const actions: Actions = {
	request: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, { error: 'Request could not be verified.', code: csrfError.code });
		}
		const auth = getRuntimeAuthService();
		try {
			const result = await auth.requestPasswordReset({
				email: String(formData.get('email') ?? ''),
				ip: getClientIp(event)
			});
			return { success: result.message, action: 'request' as const };
		} catch (error) {
			if (error instanceof ConfigError) {
				setRetryAfterHeader(event, error);
				return fail(error.status, { error: error.message, code: error.code, action: 'request' as const });
			}
			throw error;
		}
	},
	reset: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, { error: 'Request could not be verified.', code: csrfError.code });
		}
		const auth = getRuntimeAuthService();
		try {
			await auth.consumePasswordReset({
				token: String(formData.get('token') ?? ''),
				newPassword: String(formData.get('new_password') ?? ''),
				confirmPassword: String(formData.get('confirm_password') ?? '')
			});
			throw redirect(303, '/login?notice=password_reset');
		} catch (error) {
			if (error instanceof ConfigError) {
				return fail(error.status, { error: error.message, code: error.code, action: 'reset' as const });
			}
			throw error;
		}
	}
};
