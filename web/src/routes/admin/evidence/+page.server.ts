import { error, fail, redirect } from '@sveltejs/kit';
import { hasCapability } from '../../../lib/server/auth/capabilities';
import {
	ensureCsrfCookie,
	getAuthRuntimeConfig,
	getRuntimeAuthService,
	readSessionToken,
	verifyFormSubmission
} from '../../../lib/server/auth/http';
import type { Actor } from '../../../lib/server/audit';
import { getAppDatabase } from '../../../lib/server/db/client';
import { ConfigError } from '../../../lib/server/errors';
import { UploadService } from '../../../lib/server/evidence';
import type { Actions, PageServerLoad } from './$types';

const EVIDENCE_ACCESS_CAPABILITIES = [
	'ban.create',
	'ban.edit.own',
	'ban.edit.group',
	'ban.edit.all',
	'ban.delete',
	'submission.manage',
	'settings.manage'
] as const;

function canAccessEvidence(actor: Actor): boolean {
	if (actor.isOwner === true) return true;
	return EVIDENCE_ACCESS_CAPABILITIES.some((capability) => hasCapability(actor, capability));
}

function stringField(formData: FormData, name: string): string | null {
	const value = formData.get(name);
	return typeof value === 'string' ? value : null;
}

function uploadService(): UploadService {
	return new UploadService(getAppDatabase(), { env: process.env });
}

export const load: PageServerLoad = async ({ cookies, url }) => {
	const runtime = getAuthRuntimeConfig();
	const auth = getRuntimeAuthService();
	const token = readSessionToken(cookies);
	const session = token ? await auth.getSession(token) : null;
	if (!session) {
		throw redirect(303, `/login?redirect=${encodeURIComponent(url.pathname)}`);
	}
	if (!canAccessEvidence(session.admin.actor)) {
		throw error(403, 'Forbidden');
	}
	const csrfToken = ensureCsrfCookie(cookies, runtime);
	const demos = await uploadService().listEvidence(session.admin.actor);
	return {
		csrfToken,
		profile: session.profile,
		demos
	};
};

export const actions: Actions = {
	upload: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, {
				error: 'Request could not be verified.',
				code: csrfError.code,
				action: 'upload' as const
			});
		}
		const auth = getRuntimeAuthService();
		const token = readSessionToken(event.cookies);
		const session = token ? await auth.getSession(token) : null;
		if (!session) {
			return fail(401, {
				error: 'Please log in again.',
				code: 'auth.unauthorized',
				action: 'upload' as const
			});
		}
		const file = formData.get('file');
		const candidate = file as File | string | null;
		if (
			!candidate ||
			typeof candidate === 'string' ||
			typeof candidate.stream !== 'function' ||
			typeof candidate.name !== 'string'
		) {
			return fail(400, {
				error: 'Choose a demo or evidence file to upload.',
				code: 'upload.file_required',
				action: 'upload' as const
			});
		}
		try {
			const demo = await uploadService().uploadEvidence({
				actor: session.admin.actor,
				filename: candidate.name,
				contentType: candidate.type,
				stream: candidate.stream() as ReadableStream<Uint8Array>,
				declaredSize: candidate.size,
				banId: stringField(formData, 'ban_id'),
				submissionId: stringField(formData, 'submission_id'),
				demoType: stringField(formData, 'demo_type')
			});
			return {
				success: `Uploaded ${demo.originalFilename}.`,
				uploadedId: demo.id,
				action: 'upload' as const
			};
		} catch (caught) {
			if (caught instanceof ConfigError) {
				return fail(caught.status, {
					error: caught.message,
					code: caught.code,
					action: 'upload' as const
				});
			}
			throw caught;
		}
	},
	remove: async (event) => {
		const runtime = getAuthRuntimeConfig();
		const formData = await event.request.formData();
		const csrfError = verifyFormSubmission(event, formData, runtime);
		if (csrfError) {
			return fail(csrfError.status, {
				error: 'Request could not be verified.',
				code: csrfError.code,
				action: 'remove' as const
			});
		}
		const auth = getRuntimeAuthService();
		const token = readSessionToken(event.cookies);
		const session = token ? await auth.getSession(token) : null;
		if (!session) {
			return fail(401, {
				error: 'Please log in again.',
				code: 'auth.unauthorized',
				action: 'remove' as const
			});
		}
		try {
			await uploadService().removeEvidence({
				actor: session.admin.actor,
				demoId: stringField(formData, 'demo_id') ?? '',
				reason: stringField(formData, 'removal_reason')
			});
			return { success: 'Demo evidence removed.', action: 'remove' as const };
		} catch (caught) {
			if (caught instanceof ConfigError) {
				return fail(caught.status, {
					error: caught.message,
					code: caught.code,
					action: 'remove' as const
				});
			}
			throw caught;
		}
	}
};
