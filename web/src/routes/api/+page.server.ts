import { getAppDatabase } from '../../lib/server/db/client';
import { SettingsService } from '../../lib/server/settings';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const settings = new SettingsService(getAppDatabase());
	const [rateLimit, cacheTtl] = await Promise.all([
		settings.get('api.rate_limit_per_minute'),
		settings.get('api.cache_ttl_seconds')
	]);
	return { rateLimit, cacheTtl };
};
