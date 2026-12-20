import { error, redirect } from '@sveltejs/kit';
import {
	effectiveCapabilityList,
	hasCapability
} from '../../lib/server/auth/capabilities';
import {
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	readSessionToken
} from '../../lib/server/auth/http';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname)}`);
	}
	const capabilities = effectiveCapabilityList(session.profile);
	if (capabilities.length === 0) {
		throw error(403, 'Forbidden');
	}
	const csrfToken = ensureCsrfCookie(cookies, runtime);
	return {
		csrfToken,
		profile: session.profile,
		menu: {
			owner: hasCapability(session.profile, 'owner'),
			settings: hasCapability(session.profile, 'settings.manage'),
			bans:
				hasCapability(session.profile, 'ban.create') ||
				hasCapability(session.profile, 'ban.edit.all') ||
				hasCapability(session.profile, 'ban.edit.own') ||
				hasCapability(session.profile, 'ban.edit.group') ||
				hasCapability(session.profile, 'ban.unban.any') ||
				hasCapability(session.profile, 'ban.unban.own') ||
				hasCapability(session.profile, 'ban.unban.group') ||
				hasCapability(session.profile, 'ban.delete'),
			admins: hasCapability(session.profile, 'admin.view'),
			groups: hasCapability(session.profile, 'group.view'),
			audit: session.profile.isOwner === true
		}
	};
};
