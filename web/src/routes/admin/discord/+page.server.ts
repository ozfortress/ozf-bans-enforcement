import { error } from '@sveltejs/kit';
import { hasCapability } from '../../../lib/server/auth/capabilities';
import { getAppDatabase } from '../../../lib/server/db/client';
import { ConfigError } from '../../../lib/server/errors';
import { DiscordWebhookService } from '../../../lib/server/discord';
import { DISCORD_EVENT_TYPES } from '../../../lib/server/discord/events';
import {
	actionFailure,
	checkbox,
	csrfFor,
	loadAdminSession,
	readAdminAction,
	stringField
} from '../../../lib/server/route-utils';
import type { Actions, PageServerLoad } from './$types';

const VISIBLE_EVENTS = DISCORD_EVENT_TYPES.filter(
	(event) => event.startsWith('ban.') || event.startsWith('comm.')
);

function service(): DiscordWebhookService {
	return new DiscordWebhookService(getAppDatabase(), { env: process.env });
}

function intField(formData: FormData, name: string): number {
	const value = Number(stringField(formData, name));
	if (!Number.isSafeInteger(value) || value < 1) {
		throw new ConfigError('validation.invalid_input', 'Invalid record id', { status: 400 });
	}
	return value;
}

export const load: PageServerLoad = async (event) => {
	const session = await loadAdminSession(event);
	if (!hasCapability(session.admin.actor, 'settings.manage')) throw error(403, 'Forbidden');
	const webhookService = service();
	const [webhooks, deliveries] = await Promise.all([
		webhookService.listWebhooks(session.admin.actor),
		webhookService.listDeliveries(session.admin.actor, { limit: 100 })
	]);
	return {
		csrfToken: csrfFor(event),
		profile: session.profile,
		webhooks,
		deliveries,
		events: VISIBLE_EVENTS,
		keyConfigured: Boolean(process.env.APP_ENCRYPTION_KEY)
	};
};

export const actions: Actions = {
	create: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await service().createWebhook(ctx.session.admin.actor, {
				name: stringField(ctx.formData, 'name'),
				url: stringField(ctx.formData, 'url'),
				enabled: checkbox(ctx.formData, 'enabled'),
				events: ctx.formData.getAll('events').map((value) => String(value))
			});
			return { success: 'Discord webhook created.', action: 'create' as const };
		} catch (caught) {
			return actionFailure(caught, 'create');
		}
	},
	update: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			const id = intField(ctx.formData, 'webhook_id');
			const input: Record<string, unknown> = {
				name: stringField(ctx.formData, 'name'),
				enabled: checkbox(ctx.formData, 'enabled'),
				events: ctx.formData.getAll('events').map((value) => String(value))
			};
			const url = stringField(ctx.formData, 'url').trim();
			if (url !== '') input.url = url;
			await service().updateWebhook(ctx.session.admin.actor, id, input);
			return { success: 'Discord webhook updated.', action: 'update' as const };
		} catch (caught) {
			return actionFailure(caught, 'update');
		}
	},
	delete: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await service().deleteWebhook(ctx.session.admin.actor, intField(ctx.formData, 'webhook_id'));
			return { success: 'Discord webhook deleted.', action: 'delete' as const };
		} catch (caught) {
			return actionFailure(caught, 'delete');
		}
	},
	test: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			const result = await service().testSend(
				ctx.session.admin.actor,
				intField(ctx.formData, 'webhook_id')
			);
			return result.ok
				? { success: 'Test delivery accepted by Discord.', action: 'test' as const }
				: {
						error: `Test delivery failed (${result.errorCode ?? 'unknown error'}).`,
						code: result.errorCode ?? 'discord.test_failed',
						action: 'test' as const
					};
		} catch (caught) {
			return actionFailure(caught, 'test');
		}
	},
	replay: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await service().replayDelivery(ctx.session.admin.actor, intField(ctx.formData, 'delivery_id'));
			return { success: 'Delivery queued for replay.', action: 'replay' as const };
		} catch (caught) {
			return actionFailure(caught, 'replay');
		}
	}
};
