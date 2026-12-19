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
import {
	AdminService,
	GroupService,
	getCapabilityMatrix
} from '../../../lib/server/admin';
import type { Actions, PageServerLoad } from './$types';

function adminService(): AdminService {
	return new AdminService(getAppDatabase(), { env: process.env });
}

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

function parseOptionalIdParam(value: string | null): number | undefined {
	if (!value || !/^\d+$/.test(value)) return undefined;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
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
	const search = url.searchParams.get('search') ?? '';
	const groupId = parseOptionalIdParam(url.searchParams.get('group'));
	const capability = url.searchParams.get('capability') || undefined;
	let admins;
	try {
		admins = await adminService().listAdmins({
			actor,
			search,
			groupId,
			capability,
			limit: 200
		});
	} catch (caught) {
		throwRouteError(caught);
	}
	let groups: Array<{
		id: number;
		name: string;
		isOwner: boolean;
		capabilities: string[];
	}> = [];
	if (hasCapability(actor, 'group.view')) {
		try {
			const listed = await groupService().listGroups({ actor });
			groups = listed.map((group) => ({
				id: group.id,
				name: group.name,
				isOwner: group.isOwner,
				capabilities: group.capabilities
			}));
		} catch {
			groups = [];
		}
	}
	const csrfToken = ensureCsrfCookie(cookies, runtime);
	return {
		csrfToken,
		profile: session.profile,
		admins,
		groups,
		search,
		selectedGroupId: groupId ?? null,
		selectedCapability: capability ?? '',
		capabilityMatrix: getCapabilityMatrix(),
		permissions: {
			create: hasCapability(actor, 'admin.create'),
			edit: hasCapability(actor, 'admin.edit'),
			delete: hasCapability(actor, 'admin.delete'),
			viewEmail: hasCapability(actor, 'admin.edit'),
			groupView: hasCapability(actor, 'group.view')
		}
	};
};

export const actions: Actions = {
	create: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const result = await adminService().createAdmin({
				actor: session.admin.actor,
				username: String(formData.get('username') ?? ''),
				email: String(formData.get('email') ?? ''),
				steamId: String(formData.get('steam_id') ?? ''),
				password: formData.get('password') ? String(formData.get('password')) : undefined,
				capabilities: formData.getAll('capabilities').map((value) => String(value)),
				isOwner: ['1', 'true', 'on'].includes(String(formData.get('is_owner') ?? '')),
				immunity: String(formData.get('immunity') ?? '0'),
				groupIds: formData
					.getAll('group_ids')
					.map((value) => String(value))
					.filter((value) => /^\d+$/.test(value))
			});
			return {
				success: `Admin ${result.admin.username} created.`,
				action: 'create' as const,
				createdId: result.admin.id,
				generatedPassword: result.generatedPassword ?? null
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
			const adminId = String(formData.get('admin_id') ?? '');
			const input: Parameters<AdminService['updateAdmin']>[0] = {
				actor: session.admin.actor,
				adminId
			};
			const username = optionalField(formData, 'username');
			if (username !== undefined) input.username = username;
			const email = optionalField(formData, 'email');
			if (email !== undefined) input.email = email;
			const steamId = optionalField(formData, 'steam_id');
			if (steamId !== undefined) input.steamId = steamId;
			const immunity = optionalField(formData, 'immunity');
			if (immunity !== undefined) input.immunity = immunity;
			if (formData.has('capabilities_present')) {
				input.capabilities = formData.getAll('capabilities').map((value) => String(value));
			}
			if (formData.has('is_active_present')) {
				input.isActive = ['1', 'true', 'on'].includes(String(formData.get('is_active') ?? ''));
			}
			if (formData.has('is_owner_present')) {
				input.isOwner = ['1', 'true', 'on'].includes(String(formData.get('is_owner') ?? ''));
			}
			const updated = await adminService().updateAdmin(input);
			return {
				success: `Admin ${updated.username} updated.`,
				action: 'update' as const,
				updatedId: updated.id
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
			const result = await adminService().deleteAdmin({
				actor: session.admin.actor,
				adminId: String(formData.get('admin_id') ?? ''),
				reason: optionalField(formData, 'reason') ?? null
			});
			return { success: 'Admin deleted.', action: 'delete' as const, deletedId: result.adminId };
		} catch (caught) {
			return actionFailure(caught, 'delete');
		}
	},
	resetPassword: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const newPassword = formData.get('new_password');
			const result = await adminService().setAdminPassword({
				actor: session.admin.actor,
				adminId: String(formData.get('admin_id') ?? ''),
				newPassword: newPassword ? String(newPassword) : undefined
			});
			return {
				success: 'Password reset and sessions revoked.',
				action: 'resetPassword' as const,
				generatedPassword: result.generatedPassword ?? null
			};
		} catch (caught) {
			return actionFailure(caught, 'resetPassword');
		}
	},
	issueReset: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const result = await adminService().issuePasswordResetToken({
				actor: session.admin.actor,
				adminId: String(formData.get('admin_id') ?? '')
			});
			return {
				success: 'Password reset link generated. It is shown only once.',
				action: 'issueReset' as const,
				resetUrl: result.resetUrl,
				expiresAt: result.expiresAt.toISOString()
			};
		} catch (caught) {
			return actionFailure(caught, 'issueReset');
		}
	},
	revokeSessions: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const sessionId = optionalField(formData, 'session_id');
			const result = await adminService().revokeAdminSessions({
				actor: session.admin.actor,
				adminId: String(formData.get('admin_id') ?? ''),
				sessionId: sessionId ? sessionId : undefined,
				currentSessionId: session.session.id
			});
			return {
				success: `Revoked ${result.revoked} session(s).`,
				action: 'revokeSessions' as const,
				revoked: result.revoked
			};
		} catch (caught) {
			return actionFailure(caught, 'revokeSessions');
		}
	},
	setGroups: async (event) => {
		const ctx = await readAction(event);
		if (!ctx.ok) return ctx.response;
		const { formData, session } = ctx;
		try {
			const result = await groupService().setAdminGroups({
				actor: session.admin.actor,
				adminId: String(formData.get('admin_id') ?? ''),
				groupIds: formData
					.getAll('group_ids')
					.map((value) => String(value))
					.filter((value) => /^\d+$/.test(value))
			});
			return {
				success: 'Group membership updated.',
				action: 'setGroups' as const,
				groupIds: result.groupIds
			};
		} catch (caught) {
			return actionFailure(caught, 'setGroups');
		}
	}
};
