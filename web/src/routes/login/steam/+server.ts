import { redirect } from '@sveltejs/kit';
import {
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	issueOpenIdState,
	steamRealm,
	steamReturnTo
} from '../../../lib/server/auth/http';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies, url }) => {
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const settings = await auth.getAuthSettings();
	if (!settings.steamLogin) {
		throw redirect(303, '/login?error=steam_disabled');
	}
	const state = issueOpenIdState(cookies, runtime);
	const loginUrl = auth.getSteamClient().buildLoginUrl({
		returnTo: steamReturnTo(runtime, url),
		realm: steamRealm(runtime, url),
		state: state.state
	});
	return new Response(null, {
		status: 302,
		headers: {
			Location: loginUrl,
			'Cache-Control': 'no-store'
		}
	});
};
