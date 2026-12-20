import { hasCapability } from '../lib/server/auth/capabilities';
import {
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	readSessionToken
} from '../lib/server/auth/http';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ cookies }) => {
	const token = readSessionToken(cookies);
	if (!token) return { shell: null };

	const auth = getRuntimeAuthService();
	const session = await auth.getSession(token);
	if (!session) return { shell: null };

	const profile = session.profile;
	const csrfToken = ensureCsrfCookie(cookies, getAuthRuntimeConfig());
	return {
		shell: {
			csrfToken,
			viewer: {
				username: profile.username,
				isOwner: profile.isOwner === true
			},
			nav: {
				bans:
					hasCapability(profile, 'ban.create') ||
					hasCapability(profile, 'ban.edit.all') ||
					hasCapability(profile, 'ban.edit.own') ||
					hasCapability(profile, 'ban.edit.group') ||
					hasCapability(profile, 'ban.unban.any') ||
					hasCapability(profile, 'ban.unban.own') ||
					hasCapability(profile, 'ban.unban.group') ||
					hasCapability(profile, 'ban.delete'),
				comms:
					hasCapability(profile, 'comm.create') ||
					hasCapability(profile, 'ban.edit.all') ||
					hasCapability(profile, 'ban.edit.own') ||
					hasCapability(profile, 'ban.edit.group') ||
					hasCapability(profile, 'ban.unban.any') ||
					hasCapability(profile, 'ban.unban.own') ||
					hasCapability(profile, 'ban.unban.group') ||
					hasCapability(profile, 'ban.delete'),
				admins: hasCapability(profile, 'admin.view'),
				groups: hasCapability(profile, 'group.view'),
				settings: hasCapability(profile, 'settings.manage'),
				audit: profile.isOwner === true,
				owner: hasCapability(profile, 'owner')
			}
		}
	};
};
