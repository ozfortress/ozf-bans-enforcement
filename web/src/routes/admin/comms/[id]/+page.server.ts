import { error, redirect } from '@sveltejs/kit';
import { hasCapability } from '../../../../lib/server/auth/capabilities';
import { getClientIp } from '../../../../lib/server/auth/http';
import { getAppDatabase } from '../../../../lib/server/db/client';
import { getRuntimeRedisClient } from '../../../../lib/server/api/redis';
import { ModerationService, moderationFormInput } from '../../../../lib/server/moderation';
import { listBanReasons } from '../../../../lib/server/reasons';
import { listDurationPresets } from '../../../../lib/server/reasons/presets';
import { SettingsService } from '../../../../lib/server/settings';
import { utcToDatetimeLocal } from '../../../../lib/server/domain/time';
import { ConfigError } from '../../../../lib/server/errors';
import {
	actionFailure,
	csrfFor,
	loadAdminSession,
	readAdminAction,
	stringField,
	throwRouteError
} from '../../../../lib/server/route-utils';
import type { Actions, PageServerLoad } from './$types';

function service(): ModerationService {
	return new ModerationService(getAppDatabase(), {
		env: process.env,
		redis: getRuntimeRedisClient(process.env)
	});
}

function parseId(value: string): number {
	if (!/^\d+$/.test(value)) throw error(404, 'Comms block not found');
	const id = Number(value);
	if (!Number.isSafeInteger(id) || id < 1) throw error(404, 'Comms block not found');
	return id;
}

export const load: PageServerLoad = async (event) => {
	const session = await loadAdminSession(event);
	const id = parseId(event.params.id);
	const db = getAppDatabase();
	let record;
	try {
		record = await service().getComm(session.admin.actor, id);
	} catch (caught) {
		throwRouteError(caught);
	}
	const [comments, history, reasons, presets, timezone] = await Promise.all([
		service().listComments(session.admin.actor, 'comm', id),
		record.steamId ? service().playerHistory(session.admin.actor, record.steamId) : Promise.resolve(null),
		listBanReasons(db, { activeOnly: false }),
		listDurationPresets(db, { activeOnly: false }),
		new SettingsService(db).get('site.timezone')
	]);
	const actor = session.admin.actor;
	return {
		csrfToken: csrfFor(event),
		profile: session.profile,
		record,
		comments,
		history,
		reasons,
		presets: presets.filter((preset) => preset.isActive),
		timezone,
		endsLocal: record.endsAt ? utcToDatetimeLocal(record.endsAt, timezone) : '',
		justCreated: event.url.searchParams.has('created'),
		permissions: {
			edit: hasCapability(actor, 'ban.edit.all') || hasCapability(actor, 'ban.edit.own') || hasCapability(actor, 'ban.edit.group'),
			unban: hasCapability(actor, 'ban.unban.any') || hasCapability(actor, 'ban.unban.own') || hasCapability(actor, 'ban.unban.group'),
			delete: hasCapability(actor, 'ban.delete'),
			reapply: hasCapability(actor, 'comm.create') || hasCapability(actor, 'ban.create'),
			note: hasCapability(actor, 'ban.create')
		}
	};
};

export const actions: Actions = {
	update: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const id = parseId(event.params.id ?? '');
		try {
			const input = moderationFormInput(ctx.formData);
			input.adminIp = getClientIp(event);
			await service().updateComm(ctx.session.admin.actor, id, input);
			return { success: 'Comms block updated.', action: 'update' as const };
		} catch (caught) {
			return actionFailure(caught, 'update');
		}
	},
	unban: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const id = parseId(event.params.id ?? '');
		try {
			await service().unbanComm(ctx.session.admin.actor, id, {
				reason: stringField(ctx.formData, 'removal_reason')
			});
			return { success: 'Comms block removed.', action: 'unban' as const };
		} catch (caught) {
			return actionFailure(caught, 'unban');
		}
	},
	delete: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const id = parseId(event.params.id ?? '');
		try {
			await service().deleteComm(ctx.session.admin.actor, id, {
				reason: stringField(ctx.formData, 'removal_reason')
			});
			return { success: 'Comms block deleted.', action: 'delete' as const };
		} catch (caught) {
			return actionFailure(caught, 'delete');
		}
	},
	reapply: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const id = parseId(event.params.id ?? '');
		let created;
		try {
			created = await service().reapplyComm(ctx.session.admin.actor, id);
		} catch (caught) {
			return actionFailure(caught, 'reapply');
		}
		throw redirect(303, `/admin/comms/${created.id}?created=1`);
	},
	comment: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const id = parseId(event.params.id ?? '');
		try {
			await service().addComment(ctx.session.admin.actor, 'comm', id, ctx.formData.get('body'));
			return { success: 'Comment added.', action: 'comment' as const };
		} catch (caught) {
			return actionFailure(caught, 'comment');
		}
	},
	note: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const id = parseId(event.params.id ?? '');
		try {
			const record = await service().getComm(ctx.session.admin.actor, id);
			if (!record.steamId) {
				throw new ConfigError('validation.invalid_input', 'Comms block has no Steam ID', { status: 400 });
			}
			await service().addPlayerNote(ctx.session.admin.actor, record.steamId, ctx.formData.get('body'));
			return { success: 'Private note added.', action: 'note' as const };
		} catch (caught) {
			return actionFailure(caught, 'note');
		}
	},
	deleteComment: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const commentId = Number(stringField(ctx.formData, 'comment_id'));
		try {
			await service().deleteComment(ctx.session.admin.actor, commentId);
			return { success: 'Comment deleted.', action: 'deleteComment' as const };
		} catch (caught) {
			return actionFailure(caught, 'deleteComment');
		}
	},
	deleteNote: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		const noteId = Number(stringField(ctx.formData, 'note_id'));
		try {
			await service().deletePlayerNote(ctx.session.admin.actor, noteId);
			return { success: 'Private note deleted.', action: 'deleteNote' as const };
		} catch (caught) {
			return actionFailure(caught, 'deleteNote');
		}
	}
};
