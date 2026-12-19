import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { hasCapability } from '../../../lib/server/auth/capabilities';
import {
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	readSessionToken,
	verifyFormSubmission
} from '../../../lib/server/auth/http';
import { getAppDatabase } from '../../../lib/server/db/client';
import { ConfigError } from '../../../lib/server/errors';
import { GroupService, getCapabilityMatrix } from '../../../lib/server/admin';
import type { Actions, PageServerLoad } from './$types';

function groupService(): GroupService {
	return new GroupService(getAppDatabase());
}

function throwRouteError(caught: unknown): never {
	if (caught instanceof ConfigError) {
		if (caught.status === 403) throw error(403, 'Forbidden');
		if (caught.status === 404) throw error(404, caught.message);
		if (caught.status === 400) throw error(400, caught.message);
	}
	throw caught;
}

function actionFailure(caught: unknown, action: string) {
	if (caught instanceof ConfigError) {
		return fail(caught.status, { error: caught.message, code: caught.code, action });
	}
	throw caught;
}

async function readAction(event: RequestEvent) {
	const runtime = getAuthRuntimeConfig();
	const formData = await event.request.formData();
	const csrfError = verifyFormSubmission(event, formData, runtime);
	if (csrfError) {
		return {
			ok: false as const,
			response: fail(csrfError.status, {
				error: 'Request could not be verified.',
				code: csrfError.code
			})
		};
	}
	const auth = getRuntimeAuthService();
	const token = readSessionToken(event.cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		return {
			ok: false as const,
			response: fail(401, { error: 'Please log in again.', code: 'auth.unauthorized' })
		};
	}
	return { ok: true as const, formData, session };
}

function optionalField(formData: FormData, name: string): string | undefined {
	if (!formData.has(name)) return undefined;
	const value = formData.get(name);
	return typeof value === 'string' ? value : '';
}

export const load: PageServerLoad = async ({ cookies, url }) => {
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname)}`);
	}
	const actor = session.admin.actor;
	let groups;
	try {
		groups = await groupService().listGroups({ actor });
	} catch (caught) {
		throwRouteError(caught);
	}
	const csrfToken = ensureCsrfCookie(cookies, runtime);
	return {
		csrfToken,
		profile: session.profile,
		groups,
		capabilityMatrix: getCapabilityMatrix(),
		permissions: {
			create: hasCapability(actor, 'group.create'),
			edit: hasCapability(actor, 'group.edit'),
			delete: hasCapability(actor, 'group.delete'),
			members: hasCapability(actor, 'admin.edit')
		}
	};
};

export const actions: Actions = {
	create: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const group = await groupService().createGroup({
				actor: session.admin.actor,
				name: String(formData.get('name') ?? ''),
				capabilities: formData.getAll('capabilities').map((value) => String(value)),
				isOwner: ['1', 'true', 'on'].includes(String(formData.get('is_owner') ?? '')),
				position: optionalField(formData, 'position') ?? 0
			});
			return {
				success: `Group ${group.name} created.`,
				action: 'create' as const,
				createdId: group.id
			};
		} catch (caught) {
			return actionFailure(caught, 'create');
		}
	},
	update: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const input: Parameters<GroupService['updateGroup']>[0] = {
				actor: session.admin.actor,
				groupId: String(formData.get('group_id') ?? '')
			};
			const name = optionalField(formData, 'name');
			if (name !== undefined) input.name = name;
			const position = optionalField(formData, 'position');
			if (position !== undefined) input.position = position;
			if (formData.has('capabilities_present')) {
				input.capabilities = formData.getAll('capabilities').map((value) => String(value));
			}
			if (formData.has('is_owner_present')) {
				input.isOwner = ['1', 'true', 'on'].includes(String(formData.get('is_owner') ?? ''));
			}
			const group = await groupService().updateGroup(input);
			return {
				success: `Group ${group.name} updated.`,
				action: 'update' as const,
				updatedId: group.id
			};
		} catch (caught) {
			return actionFailure(caught, 'update');
		}
	},
	delete: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const result = await groupService().deleteGroup({
				actor: session.admin.actor,
				groupId: String(formData.get('group_id') ?? '')
			});
			return { success: 'Group deleted.', action: 'delete' as const, deletedId: result.groupId };
		} catch (caught) {
			return actionFailure(caught, 'delete');
		}
	},
	addMember: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			await groupService().addGroupMember({
				actor: session.admin.actor,
				groupId: String(formData.get('group_id') ?? ''),
				adminId: String(formData.get('admin_id') ?? '')
			});
			return { success: 'Admin added to group.', action: 'addMember' as const };
		} catch (caught) {
			return actionFailure(caught, 'addMember');
		}
	},
	removeMember: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			await groupService().removeGroupMember({
				actor: session.admin.actor,
				groupId: String(formData.get('group_id') ?? ''),
				adminId: String(formData.get('admin_id') ?? '')
			});
			return { success: 'Admin removed from group.', action: 'removeMember' as const };
		} catch (caught) {
			return actionFailure(caught, 'removeMember');
		}
	}
};
