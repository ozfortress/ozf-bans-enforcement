import { error } from '@sveltejs/kit';
import { hasCapability } from '../../../lib/server/auth/capabilities';
import { getAppDatabase } from '../../../lib/server/db/client';
import { SettingsService, SETTING_DEFINITIONS } from '../../../lib/server/settings';
import {
	actionFailure,
	checkbox,
	csrfFor,
	loadAdminSession,
	readAdminAction,
	stringField
} from '../../../lib/server/route-utils';
import type { Actions, PageServerLoad } from './$types';

const EDITABLE_KEYS = [
	'site.title',
	'site.timezone',
	'dash.intro.title',
	'dash.intro.text',
	'config.dateformat',
	'banlist.bansperpage',
	'banlist.hideplayerips',
	'banlist.hideadminname',
	'config.enablenormallogin',
	'config.enablesteamlogin',
	'config.enablecomms',
	'api.cache_ttl_seconds',
	'api.rate_limit_per_minute'
] as const;

function service(): SettingsService {
	return new SettingsService(getAppDatabase(), { env: process.env });
}

export const load: PageServerLoad = async (event) => {
	const session = await loadAdminSession(event);
	if (!hasCapability(session.admin.actor, 'settings.manage')) {
		throw error(403, 'Forbidden');
	}
	const entries = await service().getAdminSettings();
	const byKey = new Map(entries.map((entry) => [entry.key, entry]));
	const editable = EDITABLE_KEYS.map((key) => ({
		key,
		entry: byKey.get(key),
		definition: SETTING_DEFINITIONS.find((definition) => definition.key === key)
	}));
	const envSecrets = entries
		.filter((entry) => entry.isSecret && entry.envVar)
		.map((entry) => ({ key: entry.key, envVar: entry.envVar, hasValue: entry.hasValue, source: entry.source }));
	return {
		csrfToken: csrfFor(event),
		profile: session.profile,
		editable,
		envSecrets
	};
};

export const actions: Actions = {
	update: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const patch: Record<string, unknown> = {};
		for (const key of EDITABLE_KEYS) {
			const definition = SETTING_DEFINITIONS.find((item) => item.key === key);
			if (!definition) continue;
			if (definition.type === 'boolean') {
				patch[key] = checkbox(ctx.formData, key);
			} else if (ctx.formData.has(key)) {
				patch[key] = stringField(ctx.formData, key);
			}
		}
		try {
			await service().update(ctx.session.admin.actor, patch);
			return { success: 'Settings saved.', action: 'update' as const };
		} catch (caught) {
			return actionFailure(caught, 'update');
		}
	}
};
