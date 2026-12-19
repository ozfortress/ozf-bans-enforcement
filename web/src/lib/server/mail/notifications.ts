/**
 * Staff notification recipient resolution.
 *
 * Submission notifications mirror the Sourcebans++ rule: an active admin is
 * notified when they are an owner, can manage submissions, or hold the
 * explicit `notify.submissions` capability. Protest notifications require both
 * `protest.manage` and `notify.protests`, and `protest.emailonlyinvolved`
 * restricts them to the admin who issued the ban when that admin has a valid
 * email address. Only active admins with a syntactically valid address are
 * ever selected; group capabilities are merged with direct capabilities.
 */

import { eq } from 'drizzle-orm';
import {
	hasCapability,
	mergeEffectiveCapabilities,
	type CapabilitySubject
} from '../auth/capabilities';
import type { AppDatabase } from '../database';
import { adminGroupMembers, adminGroups, admins } from '../db/schema';
import { isValidEmail } from './templates';

export interface NotificationRecipient {
	adminId: number;
	email: string;
}

interface AdminCandidate {
	id: number;
	email: string;
	isActive: boolean;
	removedAt: Date | null;
	isOwner: boolean;
	capabilities: string[];
	subject: CapabilitySubject;
}

interface GroupMembershipRow {
	adminId: number;
	capabilities: unknown;
	isOwner: boolean;
}

export async function listNotificationCandidates(db: AppDatabase): Promise<AdminCandidate[]> {
	const adminRows = await db.select().from(admins);
	const memberships: GroupMembershipRow[] = await db
		.select({
			adminId: adminGroupMembers.adminId,
			capabilities: adminGroups.capabilities,
			isOwner: adminGroups.isOwner
		})
		.from(adminGroupMembers)
		.innerJoin(adminGroups, eq(adminGroupMembers.groupId, adminGroups.id));

	const groupsByAdmin = new Map<number, Array<{ capabilities: unknown; isOwner: boolean }>>();
	for (const membership of memberships) {
		const list = groupsByAdmin.get(membership.adminId) ?? [];
		list.push({ capabilities: membership.capabilities, isOwner: membership.isOwner });
		groupsByAdmin.set(membership.adminId, list);
	}

	return adminRows.map((admin) => {
		const effective = mergeEffectiveCapabilities({
			directCapabilities: admin.capabilities,
			isOwner: admin.isOwner,
			groups: groupsByAdmin.get(admin.id) ?? []
		});
		const subject: CapabilitySubject = {
			isOwner: effective.isOwner,
			capabilities: effective.capabilities
		};
		return {
			id: admin.id,
			email: typeof admin.email === 'string' ? admin.email.trim() : '',
			isActive: admin.isActive && admin.removedAt === null,
			removedAt: admin.removedAt,
			isOwner: effective.isOwner,
			capabilities: effective.capabilities,
			subject
		};
	});
}

function eligibleActiveAdmins(candidates: AdminCandidate[]): AdminCandidate[] {
	return candidates.filter((admin) => admin.isActive && isValidEmail(admin.email));
}

function toRecipients(candidates: AdminCandidate[]): NotificationRecipient[] {
	const seen = new Set<string>();
	const recipients: NotificationRecipient[] = [];
	for (const admin of candidates) {
		const key = admin.email.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		recipients.push({ adminId: admin.id, email: admin.email });
	}
	return recipients;
}

export async function resolveSubmissionNotificationRecipients(
	db: AppDatabase
): Promise<NotificationRecipient[]> {
	const candidates = eligibleActiveAdmins(await listNotificationCandidates(db));
	const qualified = candidates.filter(
		(admin) =>
			hasCapability(admin.subject, 'submission.manage') ||
			hasCapability(admin.subject, 'notify.submissions')
	);
	return toRecipients(qualified);
}

export interface ProtestRecipientOptions {
	banAdminId?: number | null;
	emailOnlyInvolved?: boolean;
}

export async function resolveProtestNotificationRecipients(
	db: AppDatabase,
	options: ProtestRecipientOptions = {}
): Promise<NotificationRecipient[]> {
	const active = eligibleActiveAdmins(await listNotificationCandidates(db));
	let scope = active;
	if (options.emailOnlyInvolved === true) {
		// Restrict strictly to the involved ban admin. If that admin is
		// unknown, inactive, missing a valid email, or unqualified, notify
		// nobody rather than broadcasting to every qualified admin.
		if (options.banAdminId === null || options.banAdminId === undefined) return [];
		const involved = active.filter((admin) => admin.id === options.banAdminId);
		if (involved.length === 0) return [];
		scope = involved;
	}
	const qualified = scope.filter(
		(admin) =>
			hasCapability(admin.subject, 'protest.manage') &&
			hasCapability(admin.subject, 'notify.protests')
	);
	return toRecipients(qualified);
}
