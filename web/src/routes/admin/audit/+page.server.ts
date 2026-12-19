import { error, redirect } from '@sveltejs/kit';
import {
	getRuntimeAuthService,
	readSessionToken
} from '../../../lib/server/auth/http';
import { getAppDatabase } from '../../../lib/server/db/client';
import { ConfigError } from '../../../lib/server/errors';
import { AuditQueryService } from '../../../lib/server/admin';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname)}`);
	}
	const q = url.searchParams;
	const service = new AuditQueryService(getAppDatabase());
	let result;
	try {
		result = await service.searchAuditLog(session.admin.actor, {
			actorAdminId: q.get('actor') ?? undefined,
			actorName: q.get('actor_name') ?? undefined,
			action: q.get('action') ?? undefined,
			entityType: q.get('entity_type') ?? undefined,
			entityId: q.get('entity_id') ?? undefined,
			severity: q.get('severity') ?? undefined,
			from: q.get('from') ?? undefined,
			to: q.get('to') ?? undefined,
			text: q.get('text') ?? undefined,
			limit: q.get('limit') ?? undefined,
			offset: q.get('offset') ?? undefined
		});
	} catch (caught) {
		if (caught instanceof ConfigError) {
			if (caught.status === 403) throw error(403, 'Forbidden');
			if (caught.status === 400) throw error(400, caught.message);
		}
		throw caught;
	}
	return {
		profile: session.profile,
		result,
		filters: result.filters
	};
};
