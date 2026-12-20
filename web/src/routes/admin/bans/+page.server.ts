import { redirect } from '@sveltejs/kit';
import { hasCapability } from '../../../lib/server/auth/capabilities';
import { getClientIp } from '../../../lib/server/auth/http';
import { getAppDatabase } from '../../../lib/server/db/client';
import { getRuntimeRedisClient } from '../../../lib/server/api/redis';
import { ModerationService, moderationFormInput } from '../../../lib/server/moderation';
import { listBanReasons } from '../../../lib/server/reasons';
import { listDurationPresets } from '../../../lib/server/reasons/presets';
import { SettingsService } from '../../../lib/server/settings';
import {
	actionFailure,
	csrfFor,
	loadAdminSession,
	readAdminAction
} from '../../../lib/server/route-utils';
import type { Actions, PageServerLoad } from './$types';

function service(): ModerationService {
	return new ModerationService(getAppDatabase(), {
		env: process.env,
		redis: getRuntimeRedisClient(process.env)
	});
}

function parsePage(value: string | null): number {
	if (!value || !/^\d+$/.test(value)) return 1;
	return Math.max(1, Number(value));
}

export const load: PageServerLoad = async (event) => {
	const session = await loadAdminSession(event);
	const db = getAppDatabase();
	const page = parsePage(event.url.searchParams.get('page'));
	const limit = 50;
	const search = event.url.searchParams.get('search') ?? '';
	const statusParam = event.url.searchParams.get('status') ?? 'all';
	const status = ['all', 'active', 'expired', 'removed', 'permanent'].includes(statusParam)
		? (statusParam as 'all' | 'active' | 'expired' | 'removed' | 'permanent')
		: 'all';
	const targetTypeParam = event.url.searchParams.get('target_type') ?? '';
	const targetType = targetTypeParam === 'steam' || targetTypeParam === 'ip' ? targetTypeParam : '';
	const listed = await service().listBans(session.admin.actor, {
		search,
		status,
		targetType,
		limit,
		offset: (page - 1) * limit
	});
	const [reasons, presets, timezone] = await Promise.all([
		listBanReasons(db, { activeOnly: false }),
		listDurationPresets(db, { activeOnly: false }),
		new SettingsService(db).get('site.timezone')
	]);
	return {
		csrfToken: csrfFor(event),
		profile: session.profile,
		rows: listed.rows,
		total: listed.total,
		page,
		pageCount: Math.max(1, Math.ceil(listed.total / limit)),
		filters: { search, status, targetType },
		reasons,
		presets: presets.filter((preset) => preset.isActive),
		timezone,
		permissions: {
			create: hasCapability(session.admin.actor, 'ban.create')
		}
	};
};

export const actions: Actions = {
	create: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		let created: Awaited<ReturnType<ModerationService['createBan']>>;
		try {
			const input = moderationFormInput(ctx.formData);
			input.adminIp = getClientIp(event);
			input.source = 'web';
			created = await service().createBan(ctx.session.admin.actor, input);
		} catch (caught) {
			return actionFailure(caught, 'create');
		}
		throw redirect(303, `/admin/bans/${created.id}?created=1`);
	}
};
