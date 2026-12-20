import { error } from '@sveltejs/kit';
import { hasCapability } from '../../../lib/server/auth/capabilities';
import { getAppDatabase } from '../../../lib/server/db/client';
import {
	createBanReason,
	createDurationPreset,
	deleteBanReason,
	deleteDurationPreset,
	listBanReasons,
	listDurationPresets,
	setBanReasonActive,
	setDurationPresetActive,
	updateBanReason,
	updateDurationPreset
} from '../../../lib/server/reasons';
import {
	actionFailure,
	checkbox,
	csrfFor,
	loadAdminSession,
	readAdminAction,
	stringField
} from '../../../lib/server/route-utils';
import type { Actions, PageServerLoad } from './$types';

function unitFactor(unit: string): number {
	switch (unit) {
		case 'minutes':
			return 60;
		case 'hours':
			return 3_600;
		case 'days':
			return 86_400;
		case 'weeks':
			return 604_800;
		case 'months':
			return 2_592_000;
		case 'years':
			return 31_104_000;
		default:
			return 86_400;
	}
}

function presetLength(formData: FormData): number {
	const amount = Number(stringField(formData, 'length_amount'));
	const unit = stringField(formData, 'length_unit') || 'days';
	if (!Number.isFinite(amount) || amount <= 0) return 0;
	return Math.round(amount * unitFactor(unit));
}

export const load: PageServerLoad = async (event) => {
	const session = await loadAdminSession(event);
	if (!hasCapability(session.admin.actor, 'settings.manage')) throw error(403, 'Forbidden');
	const db = getAppDatabase();
	const [reasons, presets] = await Promise.all([
		listBanReasons(db, { activeOnly: false }),
		listDurationPresets(db, { activeOnly: false })
	]);
	return {
		csrfToken: csrfFor(event),
		profile: session.profile,
		reasons,
		presets
	};
};

export const actions: Actions = {
	createReason: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await createBanReason(
				getAppDatabase(),
				{
					label: stringField(ctx.formData, 'label'),
					description: stringField(ctx.formData, 'description'),
					isActive: checkbox(ctx.formData, 'is_active')
				},
				{ actor: ctx.session.admin.actor }
			);
			return { success: 'Reason created.', action: 'createReason' as const };
		} catch (caught) {
			return actionFailure(caught, 'createReason');
		}
	},
	updateReason: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await updateBanReason(
				getAppDatabase(),
				Number(stringField(ctx.formData, 'reason_id')),
				{
					label: stringField(ctx.formData, 'label'),
					description: stringField(ctx.formData, 'description'),
					isActive: checkbox(ctx.formData, 'is_active')
				},
				{ actor: ctx.session.admin.actor }
			);
			return { success: 'Reason updated.', action: 'updateReason' as const };
		} catch (caught) {
			return actionFailure(caught, 'updateReason');
		}
	},
	deleteReason: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await deleteBanReason(getAppDatabase(), Number(stringField(ctx.formData, 'reason_id')), {
				actor: ctx.session.admin.actor
			});
			return { success: 'Reason deleted.', action: 'deleteReason' as const };
		} catch (caught) {
			return actionFailure(caught, 'deleteReason');
		}
	},
	toggleReason: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await setBanReasonActive(
				getAppDatabase(),
				Number(stringField(ctx.formData, 'reason_id')),
				checkbox(ctx.formData, 'is_active'),
				{ actor: ctx.session.admin.actor }
			);
			return { success: 'Reason status updated.', action: 'toggleReason' as const };
		} catch (caught) {
			return actionFailure(caught, 'toggleReason');
		}
	},
	createPreset: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await createDurationPreset(
				getAppDatabase(),
				{
					name: stringField(ctx.formData, 'name'),
					label: stringField(ctx.formData, 'label'),
					lengthSeconds: presetLength(ctx.formData),
					isActive: checkbox(ctx.formData, 'is_active')
				},
				{ actor: ctx.session.admin.actor }
			);
			return { success: 'Duration preset created.', action: 'createPreset' as const };
		} catch (caught) {
			return actionFailure(caught, 'createPreset');
		}
	},
	updatePreset: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await updateDurationPreset(
				getAppDatabase(),
				Number(stringField(ctx.formData, 'preset_id')),
				{
					name: stringField(ctx.formData, 'name'),
					label: stringField(ctx.formData, 'label'),
					lengthSeconds: presetLength(ctx.formData),
					isActive: checkbox(ctx.formData, 'is_active')
				},
				{ actor: ctx.session.admin.actor }
			);
			return { success: 'Duration preset updated.', action: 'updatePreset' as const };
		} catch (caught) {
			return actionFailure(caught, 'updatePreset');
		}
	},
	deletePreset: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await deleteDurationPreset(getAppDatabase(), Number(stringField(ctx.formData, 'preset_id')), {
				actor: ctx.session.admin.actor
			});
			return { success: 'Duration preset deleted.', action: 'deletePreset' as const };
		} catch (caught) {
			return actionFailure(caught, 'deletePreset');
		}
	},
	togglePreset: async (event) => {
		const ctx = await readAdminAction(event);
		if (!ctx.ok) return ctx.response;
		try {
			await setDurationPresetActive(
				getAppDatabase(),
				Number(stringField(ctx.formData, 'preset_id')),
				checkbox(ctx.formData, 'is_active'),
				{ actor: ctx.session.admin.actor }
			);
			return { success: 'Duration preset status updated.', action: 'togglePreset' as const };
		} catch (caught) {
			return actionFailure(caught, 'togglePreset');
		}
	}
};
