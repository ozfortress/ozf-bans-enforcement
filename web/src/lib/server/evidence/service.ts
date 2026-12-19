import { and, desc, eq, isNull } from 'drizzle-orm';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import {
	authorizeOrDeny,
	writeAudit,
	type Actor,
	type AuditSink,
	type Authorizer,
	type Clock
} from '../audit';
import { loadAdminAccess } from '../auth/sessions';
import type { AppDatabase } from '../database';
import { admins, bans, demos, submissions } from '../db/schema';
import { ConfigError } from '../errors';
import { resolveUploadConfig, type UploadConfig, type UploadConfigOverrides } from './config';
import {
	commitStagedUpload,
	deleteStoredFile,
	discardStagedUpload,
	ensureUploadRoot,
	generateStorageKey,
	isTempUploadName,
	listUploadDirectory,
	openStoredFileStream,
	statStoredFile,
	writeStreamToStaging,
	type UploadByteSource
} from './storage';
import { validateUploadMetadata } from './validation';

export type DemoRecord = typeof demos.$inferSelect;

export interface UploadServiceOptions {
	env?: Readonly<Record<string, string | undefined>>;
	config?: Partial<UploadConfigOverrides>;
	clock?: Clock;
	audit?: AuditSink;
	authorize?: Authorizer;
}

export interface UploadEvidenceInput {
	actor: Actor;
	filename: string;
	contentType: string;
	stream: UploadByteSource;
	declaredSize?: number;
	banId?: number | string | null;
	submissionId?: number | string | null;
	demoType?: string | null;
}

export interface DownloadEvidenceInput {
	actor: Actor;
	demoId: number | string;
}

export interface EvidenceDownload {
	demo: DemoRecord;
	path: string;
	stream: Readable;
	sizeBytes: number;
	sha256: string | null;
	contentType: string;
	originalFilename: string;
}

export interface RemoveEvidenceInput {
	actor: Actor;
	demoId: number | string;
	reason?: string | null;
}

export interface RemoveEvidenceResult {
	demo: DemoRecord;
	fileDeleted: boolean;
}

export interface CleanupOrphansOptions {
	minimumAgeMs?: number;
	tempGraceMs?: number;
	dryRun?: boolean;
	now?: Date;
}

export interface CleanupOrphansResult {
	scanned: number;
	removed: string[];
	skipped: string[];
	failures: Array<{ name: string; code: string }>;
}

export interface EvidenceListItem extends DemoRecord {
	uploaderName: string | null;
	canDownload: boolean;
	canRemove: boolean;
}

export const EVIDENCE_DOWNLOAD_CAPABILITIES = [
	'ban.edit.own',
	'ban.edit.group',
	'ban.edit.all',
	'submission.manage',
	'settings.manage'
] as const;

export const EVIDENCE_MANAGE_CAPABILITIES = [
	'ban.edit.all',
	'submission.manage',
	'settings.manage'
] as const;

function hasAnyCapability(actor: Actor, capabilities: readonly string[]): boolean {
	if (actor.isOwner === true) return true;
	const owned = actor.capabilities ?? [];
	return capabilities.some((capability) => owned.includes(capability));
}

function isUploader(actor: Actor, demo: Pick<DemoRecord, 'uploadedBy'>): boolean {
	return actor.adminId !== null && demo.uploadedBy !== null && actor.adminId === demo.uploadedBy;
}

export function canDownloadEvidence(
	actor: Actor,
	demo: Pick<DemoRecord, 'uploadedBy'>
): boolean {
	return isUploader(actor, demo) || hasAnyCapability(actor, EVIDENCE_DOWNLOAD_CAPABILITIES);
}

export function canRemoveEvidence(actor: Actor, demo: Pick<DemoRecord, 'uploadedBy'>): boolean {
	return isUploader(actor, demo) || hasAnyCapability(actor, EVIDENCE_MANAGE_CAPABILITIES);
}

function parseOptionalId(raw: unknown): number | null {
	if (raw === undefined || raw === null || raw === '') return null;
	if (typeof raw === 'number') {
		if (Number.isInteger(raw) && raw > 0) return raw;
		throw new ConfigError('upload.invalid_parent', 'Parent identifier is invalid', { status: 400 });
	}
	if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
		const value = Number(raw.trim());
		if (Number.isSafeInteger(value) && value > 0) return value;
	}
	throw new ConfigError('upload.invalid_parent', 'Parent identifier is invalid', { status: 400 });
}

function parseDemoId(raw: unknown): number {
	const parsed = parseOptionalId(raw);
	if (parsed === null) {
		throw new ConfigError('upload.not_found', 'Demo evidence not found', { status: 404 });
	}
	return parsed;
}

function sanitizeDemoType(raw: unknown): string | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim().toUpperCase();
	if (trimmed.length === 0) return null;
	if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
	return trimmed.slice(0, 16);
}

function sanitizeReason(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	return trimmed.slice(0, 500);
}

export class UploadService {
	readonly db: AppDatabase;
	readonly config: UploadConfig;
	private readonly clock: Clock;
	private readonly auditSink?: AuditSink;
	private readonly authorizer?: Authorizer;

	constructor(db: AppDatabase, options: UploadServiceOptions = {}) {
		this.db = db;
		this.config = resolveUploadConfig(options.env ?? process.env, options.config);
		this.clock = options.clock ?? { now: () => new Date() };
		this.auditSink = options.audit;
		this.authorizer = options.authorize;
	}

	private async resolveActiveActor(actor: Actor): Promise<Actor> {
		if (actor?.adminId === null || actor?.adminId === undefined) {
			throw new ConfigError('auth.unauthorized', 'Authentication required', { status: 401 });
		}
		const access = await loadAdminAccess(this.db, actor.adminId);
		if (!access) {
			throw new ConfigError('auth.unauthorized', 'Authentication required', { status: 401 });
		}
		return access.actor;
	}

	private async checkCapability(
		actor: Actor,
		capability: string,
		actionBase: string,
		entityId: number | null,
		metadata: Record<string, unknown> = {}
	): Promise<void> {
		await authorizeOrDeny(
			this.db,
			{ actor, clock: this.clock, audit: this.auditSink, authorize: this.authorizer },
			capability,
			actionBase,
			'demo',
			entityId,
			metadata
		);
	}

	private async checkAnyCapability(
		actor: Actor,
		capabilities: readonly string[],
		actionBase: string,
		entityId: number,
		metadata: Record<string, unknown> = {}
	): Promise<void> {
		for (const capability of capabilities) {
			const allowed = this.authorizer
				? await this.authorizer(actor, capability)
				: hasAnyCapability(actor, [capability]);
			if (allowed) return;
		}
		const at = this.clock.now();
		await writeAudit(this.db, this.auditSink, {
			actor,
			action: `${actionBase}.denied`,
			severity: 'security',
			entityType: 'demo',
			entityId,
			message: `Denied ${actionBase}: missing required capability`,
			metadata: { ...metadata, requiredCapabilities: [...capabilities] },
			at
		});
		throw new ConfigError('auth.forbidden', 'Missing required capability', {
			status: 403,
			details: { capabilities: [...capabilities] }
		});
	}

	async uploadEvidence(input: UploadEvidenceInput): Promise<DemoRecord> {
		const actor = await this.resolveActiveActor(input.actor);

		const banId = parseOptionalId(input.banId);
		const submissionId = parseOptionalId(input.submissionId);
		if (banId !== null && submissionId !== null) {
			throw new ConfigError('upload.invalid_parent', 'Demo evidence can belong to one parent only', {
				status: 400
			});
		}

		const capability =
			submissionId !== null && banId === null ? 'submission.manage' : 'ban.create';
		await this.checkCapability(actor, capability, 'demo.upload', null, {
			banId,
			submissionId
		});

		const metadata = validateUploadMetadata(input.filename, input.contentType);

		if (banId !== null) {
			const [parent] = await this.db
				.select({ id: bans.id })
				.from(bans)
				.where(eq(bans.id, banId))
				.limit(1);
			if (!parent) {
				throw new ConfigError('upload.parent_not_found', 'Parent ban was not found', {
					status: 404
				});
			}
		}
		if (submissionId !== null) {
			const [parent] = await this.db
				.select({ id: submissions.id })
				.from(submissions)
				.where(eq(submissions.id, submissionId))
				.limit(1);
			if (!parent) {
				throw new ConfigError('upload.parent_not_found', 'Parent submission was not found', {
					status: 404
				});
			}
		}

		if (
			input.declaredSize !== undefined &&
			Number.isFinite(input.declaredSize) &&
			input.declaredSize > this.config.maxBytes
		) {
			throw new ConfigError('upload.too_large', 'Upload exceeds the maximum allowed size', {
				status: 413,
				details: { maxBytes: this.config.maxBytes }
			});
		}

		const staged = await writeStreamToStaging(
			this.config.root,
			input.stream,
			this.config.maxBytes
		);
		const storageKey = generateStorageKey(metadata.extension);
		try {
			await commitStagedUpload(this.config.root, staged.tempPath, storageKey);
		} catch (error) {
			await discardStagedUpload(staged.tempPath);
			throw error;
		}

		const now = this.clock.now();
		const demoType =
			sanitizeDemoType(input.demoType) ??
			(banId !== null ? 'B' : submissionId !== null ? 'S' : null);

		let demoId = 0;
		try {
			await this.db.transaction(async (tx) => {
				const [result] = await tx.insert(demos).values({
					legacyKey: null,
					banId,
					submissionId,
					demoType,
					storedFilename: storageKey,
					originalFilename: metadata.originalFilename,
					contentType: metadata.contentType,
					sizeBytes: staged.sizeBytes,
					sha256: staged.sha256,
					uploadedBy: actor.adminId,
					removedAt: null,
					removedBy: null,
					removalReason: null,
					createdAt: now,
					updatedAt: now
				});
				demoId = Number(result.insertId);
				await writeAudit(tx, this.auditSink, {
					actor,
					action: 'demo.uploaded',
					severity: 'info',
					entityType: 'demo',
					entityId: demoId,
					message: 'Demo evidence uploaded',
					metadata: {
						demoId,
						sizeBytes: staged.sizeBytes,
						sha256: staged.sha256,
						contentType: metadata.contentType,
						extension: metadata.extension,
						banId,
						submissionId,
						demoType
					},
					at: now
				});
			});
		} catch (error) {
			await deleteStoredFile(this.config.root, storageKey).catch(() => undefined);
			throw error;
		}

		const [row] = await this.db.select().from(demos).where(eq(demos.id, demoId)).limit(1);
		if (!row) {
			await deleteStoredFile(this.config.root, storageKey).catch(() => undefined);
			throw new ConfigError('upload.storage_failed', 'Uploaded demo record was not persisted', {
				status: 500
			});
		}
		return row;
	}

	async downloadEvidence(input: DownloadEvidenceInput): Promise<EvidenceDownload> {
		const actor = await this.resolveActiveActor(input.actor);
		const demoId = parseDemoId(input.demoId);
		const [demo] = await this.db.select().from(demos).where(eq(demos.id, demoId)).limit(1);
		if (!demo) {
			throw new ConfigError('upload.not_found', 'Demo evidence not found', { status: 404 });
		}
		if (demo.removedAt !== null) {
			throw new ConfigError('upload.removed', 'Demo evidence has been removed', { status: 410 });
		}

		const uploaderAllowed = isUploader(actor, demo);
		let allowedByRole = hasAnyCapability(actor, EVIDENCE_DOWNLOAD_CAPABILITIES);
		if (!allowedByRole && this.authorizer) {
			for (const capability of EVIDENCE_DOWNLOAD_CAPABILITIES) {
				if (await this.authorizer(actor, capability)) {
					allowedByRole = true;
					break;
				}
			}
		}
		if (!uploaderAllowed && !allowedByRole) {
			await this.checkAnyCapability(
				actor,
				EVIDENCE_DOWNLOAD_CAPABILITIES,
				'demo.download',
				demo.id,
				{ sizeBytes: demo.sizeBytes }
			);
		}

		if (!demo.storedFilename) {
			throw new ConfigError('upload.file_unavailable', 'Demo file is unavailable', {
				status: 404
			});
		}
		const stored = await statStoredFile(this.config.root, demo.storedFilename);
		if (!stored) {
			throw new ConfigError('upload.file_unavailable', 'Demo file is unavailable', {
				status: 404
			});
		}
		return {
			demo,
			path: stored.path,
			stream: openStoredFileStream(stored.path),
			sizeBytes: stored.sizeBytes,
			sha256: demo.sha256,
			contentType: demo.contentType ?? 'application/octet-stream',
			originalFilename: demo.originalFilename
		};
	}

	async removeEvidence(input: RemoveEvidenceInput): Promise<RemoveEvidenceResult> {
		const actor = await this.resolveActiveActor(input.actor);
		const demoId = parseDemoId(input.demoId);
		const [demo] = await this.db.select().from(demos).where(eq(demos.id, demoId)).limit(1);
		if (!demo) {
			throw new ConfigError('upload.not_found', 'Demo evidence not found', { status: 404 });
		}

		const uploaderAllowed = isUploader(actor, demo);
		let allowedByRole = hasAnyCapability(actor, EVIDENCE_MANAGE_CAPABILITIES);
		if (!allowedByRole && this.authorizer) {
			for (const capability of EVIDENCE_MANAGE_CAPABILITIES) {
				if (await this.authorizer(actor, capability)) {
					allowedByRole = true;
					break;
				}
			}
		}
		if (!uploaderAllowed && !allowedByRole) {
			await this.checkAnyCapability(
				actor,
				EVIDENCE_MANAGE_CAPABILITIES,
				'demo.remove',
				demo.id,
				{ uploadedBy: demo.uploadedBy }
			);
		}

		if (demo.removedAt !== null) {
			return { demo, fileDeleted: false };
		}

		// Reject a symlinked/traversal stored path before touching DB state.
		let fileExists = false;
		if (demo.storedFilename) {
			const stored = await statStoredFile(this.config.root, demo.storedFilename);
			fileExists = stored !== null;
		}

		const now = this.clock.now();
		const reason = sanitizeReason(input.reason);
		let updated: DemoRecord = demo;
		await this.db.transaction(async (tx) => {
			await tx
				.update(demos)
				.set({
					removedAt: now,
					removedBy: actor.adminId,
					removalReason: reason,
					updatedAt: now
				})
				.where(and(eq(demos.id, demo.id), isNull(demos.removedAt)));
			const [fresh] = await tx.select().from(demos).where(eq(demos.id, demo.id)).limit(1);
			if (fresh) updated = fresh;
			await writeAudit(tx, this.auditSink, {
				actor,
				action: 'demo.removed',
				severity: 'info',
				entityType: 'demo',
				entityId: demo.id,
				message: 'Demo evidence removed',
				metadata: {
					demoId: demo.id,
					sizeBytes: demo.sizeBytes,
					sha256: demo.sha256,
					banId: demo.banId,
					submissionId: demo.submissionId,
					...(reason ? { reason } : {})
				},
				at: now
			});
		});

		let fileDeleted = false;
		if (fileExists) {
			try {
				fileDeleted = await deleteStoredFile(this.config.root, demo.storedFilename);
			} catch {
				fileDeleted = false;
			}
			if (!fileDeleted) {
				await writeAudit(this.db, this.auditSink, {
					actor: { adminId: null, adminName: 'system', capabilities: [], isOwner: true },
					action: 'demo.file_cleanup_failed',
					severity: 'error',
					entityType: 'demo',
					entityId: demo.id,
					message: 'Demo evidence file could not be removed after record removal',
					metadata: { demoId: demo.id },
					at: now
				});
			}
		}
		return { demo: updated, fileDeleted };
	}

	async listEvidence(viewer: Actor): Promise<EvidenceListItem[]> {
		const actor = await this.resolveActiveActor(viewer);
		const rows = await this.db
			.select({
				demo: demos,
				uploaderName: admins.username
			})
			.from(demos)
			.leftJoin(admins, eq(admins.id, demos.uploadedBy))
			.where(isNull(demos.removedAt))
			.orderBy(desc(demos.createdAt), desc(demos.id))
			.limit(200);
		return rows.map(({ demo, uploaderName }) => ({
			...demo,
			uploaderName: uploaderName ?? null,
			canDownload: demo.storedFilename.length > 0 && canDownloadEvidence(actor, demo),
			canRemove: canRemoveEvidence(actor, demo)
		}));
	}

	/**
	 * Remove files in the private upload root that no live `demos` row
	 * references. Symlinks are unlinked without following them; staging
	 * `.tmp-*` files respect the temp grace period.
	 */
	async cleanupOrphanFiles(options: CleanupOrphansOptions = {}): Promise<CleanupOrphansResult> {
		const now = options.now ?? this.clock.now();
		const minimumAgeMs = options.minimumAgeMs ?? 0;
		const tempGraceMs = options.tempGraceMs ?? this.config.tempGraceMs;
		const referencedRows = await this.db
			.select({ storedFilename: demos.storedFilename })
			.from(demos)
			.where(isNull(demos.removedAt));
		const referenced = new Set(
			referencedRows.map((row) => row.storedFilename).filter((name) => name.length > 0)
		);

		await ensureUploadRoot(this.config.root);
		const entries = await listUploadDirectory(this.config.root);
		const result: CleanupOrphansResult = {
			scanned: entries.length,
			removed: [],
			skipped: [],
			failures: []
		};
		for (const entry of entries) {
			const isTemp = isTempUploadName(entry.name);
			const keepReferenced = referenced.has(entry.name) && !entry.isSymlink;
			if (keepReferenced) {
				result.skipped.push(entry.name);
				continue;
			}
			if (!entry.isSymlink && !entry.isFile) {
				result.skipped.push(entry.name);
				continue;
			}
			const ageMs = now.getTime() - entry.mtimeMs;
			const grace = isTemp ? tempGraceMs : minimumAgeMs;
			if (ageMs < grace) {
				result.skipped.push(entry.name);
				continue;
			}
			if (options.dryRun) {
				result.removed.push(entry.name);
				continue;
			}
			try {
				// unlink removes a symlink itself and never touches its target.
				await unlink(join(this.config.root, entry.name));
				result.removed.push(entry.name);
			} catch (error) {
				if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
				result.failures.push({
					name: entry.name,
					code: (error as NodeJS.ErrnoException)?.code ?? 'UNKNOWN'
				});
			}
		}
		return result;
	}
}

export function createUploadService(
	db: AppDatabase,
	options: UploadServiceOptions = {}
): UploadService {
	return new UploadService(db, options);
}
