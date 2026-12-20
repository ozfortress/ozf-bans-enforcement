import { getAppDatabase } from '../../lib/server/db/client';
import { listPublicBans } from '../../lib/server/public-bans';
import { SettingsService } from '../../lib/server/settings';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const db = getAppDatabase();
	const pageParam = url.searchParams.get('page') ?? '';
	const page = /^\d+$/.test(pageParam) ? Number(pageParam) : 1;
	const result = await listPublicBans(db, {
		search: url.searchParams.get('search') ?? '',
		page
	});
	const timezone = await new SettingsService(db).get('site.timezone');
	return { ...result, timezone };
};
