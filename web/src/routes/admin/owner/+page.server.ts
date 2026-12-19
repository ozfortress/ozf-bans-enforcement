import { error, redirect } from '@sveltejs/kit';
import {
	getRuntimeAuthService,
	readSessionToken
} from '../../../lib/server/auth/http';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname)}`);
	}
	if (!session.profile.isOwner) {
		throw error(403, 'Forbidden');
	}
	return { profile: session.profile };
};
