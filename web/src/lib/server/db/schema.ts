import { sql } from 'drizzle-orm';
import {
	boolean,
	char,
	check,
	datetime,
	index,
	int,
	json,
	mysqlTable,
	text,
	uniqueIndex,
	varchar
} from 'drizzle-orm/mysql-core';

/**
 * Clean ozf-bans schema for MariaDB 11.
 *
 * Conventions:
 * - Every timestamp is a UTC `datetime(3)` column (application and migrator
 *   connections set the session timezone to UTC).
 * - Legacy identifiers live in nullable `legacy_id` columns with unique
 *   indexes so the one-time importer stays idempotent.
 * - Soft removal uses `removed_at` + `removal_kind` (+ `removed_by`,
 *   `removal_reason`). Active rows are `removed_at IS NULL AND
 *   (is_permanent = 1 OR ends_at > now)`.
 * - No `sb_*` table names and no server, mod, or RCON tables exist here.
 */

const createdAt = () =>
	datetime('created_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`);
const updatedAt = () =>
	datetime('updated_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`);

export const admins = mysqlTable(
	'admins',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		username: varchar('username', { length: 64 }).notNull(),
		steamId: varchar('steam_id', { length: 64 }),
		steamIdLegacy: varchar('steam_id_legacy', { length: 64 }),
		email: varchar('email', { length: 255 }).notNull(),
		passwordHash: varchar('password_hash', { length: 255 }).notNull(),
		capabilities: json('capabilities').$type<string[]>().notNull(),
		isOwner: boolean('is_owner').notNull().default(false),
		immunity: int('immunity', { unsigned: true }).notNull().default(0),
		isActive: boolean('is_active').notNull().default(true),
		failedLoginAttempts: int('failed_login_attempts', { unsigned: true }).notNull().default(0),
		lockedUntil: datetime('locked_until', { fsp: 3 }),
		lastLoginAt: datetime('last_login_at', { fsp: 3 }),
		passwordChangedAt: datetime('password_changed_at', { fsp: 3 }),
		removedAt: datetime('removed_at', { fsp: 3 }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_admins_username').on(t.username),
		uniqueIndex('uq_admins_steam_id').on(t.steamId),
		uniqueIndex('uq_admins_email').on(t.email),
		uniqueIndex('uq_admins_legacy_id').on(t.legacyId),
		index('idx_admins_active').on(t.isActive),
		check('chk_admins_capabilities_json', sql`json_valid(capabilities)`)
	]
);

export const adminGroups = mysqlTable(
	'admin_groups',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		name: varchar('name', { length: 128 }).notNull(),
		capabilities: json('capabilities').$type<string[]>().notNull(),
		isOwner: boolean('is_owner').notNull().default(false),
		position: int('position').notNull().default(0),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_admin_groups_name').on(t.name),
		uniqueIndex('uq_admin_groups_legacy_id').on(t.legacyId),
		index('idx_admin_groups_position').on(t.position),
		check('chk_admin_groups_capabilities_json', sql`json_valid(capabilities)`)
	]
);

export const adminGroupMembers = mysqlTable(
	'admin_group_members',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		adminId: int('admin_id', { unsigned: true })
			.notNull()
			.references(() => admins.id, { onDelete: 'cascade' }),
		groupId: int('group_id', { unsigned: true })
			.notNull()
			.references(() => adminGroups.id, { onDelete: 'cascade' }),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('uq_admin_group_members_pair').on(t.adminId, t.groupId),
		index('idx_admin_group_members_group').on(t.groupId)
	]
);

export const sessions = mysqlTable(
	'sessions',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		adminId: int('admin_id', { unsigned: true })
			.notNull()
			.references(() => admins.id, { onDelete: 'cascade' }),
		tokenHash: char('token_hash', { length: 64 }).notNull(),
		rememberMe: boolean('remember_me').notNull().default(false),
		expiresAt: datetime('expires_at', { fsp: 3 }).notNull(),
		lastSeenAt: datetime('last_seen_at', { fsp: 3 }),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('uq_sessions_token_hash').on(t.tokenHash),
		index('idx_sessions_admin').on(t.adminId),
		index('idx_sessions_expires').on(t.expiresAt)
	]
);

export const passwordResetTokens = mysqlTable(
	'password_reset_tokens',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		adminId: int('admin_id', { unsigned: true })
			.notNull()
			.references(() => admins.id, { onDelete: 'cascade' }),
		tokenHash: char('token_hash', { length: 64 }).notNull(),
		expiresAt: datetime('expires_at', { fsp: 3 }).notNull(),
		usedAt: datetime('used_at', { fsp: 3 }),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('uq_password_reset_tokens_hash').on(t.tokenHash),
		index('idx_password_reset_tokens_admin').on(t.adminId),
		index('idx_password_reset_tokens_expires').on(t.expiresAt)
	]
);

export const banReasons = mysqlTable(
	'ban_reasons',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		label: varchar('label', { length: 128 }).notNull(),
		description: varchar('description', { length: 255 }),
		isActive: boolean('is_active').notNull().default(true),
		position: int('position').notNull().default(0),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_ban_reasons_label').on(t.label),
		index('idx_ban_reasons_active_position').on(t.isActive, t.position)
	]
);

export const durationPresets = mysqlTable(
	'duration_presets',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		name: varchar('name', { length: 64 }).notNull(),
		label: varchar('label', { length: 128 }).notNull(),
		lengthSeconds: int('length_seconds', { unsigned: true }).notNull(),
		isActive: boolean('is_active').notNull().default(true),
		position: int('position').notNull().default(0),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_duration_presets_name').on(t.name),
		index('idx_duration_presets_active_position').on(t.isActive, t.position),
		check('chk_duration_presets_positive_length', sql`length_seconds > 0`)
	]
);

export const bans = mysqlTable(
	'bans',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		targetType: varchar('target_type', { length: 16 }).notNull().default('steam'),
		steamId: varchar('steam_id', { length: 64 }),
		steamIdLegacy: varchar('steam_id_legacy', { length: 64 }),
		playerIp: varchar('player_ip', { length: 45 }),
		playerIpLegacy: varchar('player_ip_legacy', { length: 64 }),
		playerName: varchar('player_name', { length: 128 }).notNull(),
		reasonId: int('reason_id', { unsigned: true }).references(() => banReasons.id, {
			onDelete: 'set null'
		}),
		reason: text('reason').notNull(),
		lengthSeconds: int('length_seconds', { unsigned: true }),
		isPermanent: boolean('is_permanent').notNull().default(false),
		endsAt: datetime('ends_at', { fsp: 3 }),
		adminId: int('admin_id', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		adminIp: varchar('admin_ip', { length: 45 }),
		source: varchar('source', { length: 128 }),
		country: varchar('country', { length: 8 }),
		removedAt: datetime('removed_at', { fsp: 3 }),
		removalKind: varchar('removal_kind', { length: 16 }),
		removedBy: int('removed_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		removalReason: text('removal_reason'),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_bans_legacy_id').on(t.legacyId),
		index('idx_bans_steam_active').on(t.steamId, t.removedAt, t.isPermanent, t.endsAt),
		index('idx_bans_ip_active').on(t.playerIp, t.removedAt, t.isPermanent, t.endsAt),
		index('idx_bans_status_active').on(t.removedAt, t.isPermanent, t.endsAt),
		index('idx_bans_created_at').on(t.createdAt),
		index('idx_bans_steam_created').on(t.steamId, t.createdAt),
		index('idx_bans_player_name').on(t.playerName),
		index('idx_bans_admin_id').on(t.adminId),
		index('idx_bans_reason_id').on(t.reasonId),
		check('chk_bans_target_type', sql`target_type IN ('steam', 'ip')`),
		check(
			'chk_bans_permanent_duration',
			sql`(is_permanent = 1 AND ends_at IS NULL AND length_seconds IS NULL) OR (is_permanent = 0 AND ends_at IS NOT NULL AND length_seconds IS NOT NULL AND length_seconds > 0)`
		),
		check('chk_bans_length_positive', sql`length_seconds IS NULL OR length_seconds > 0`),
		check('chk_bans_removal_kind', sql`removal_kind IS NULL OR removal_kind IN ('unbanned', 'deleted')`),
		check(
			'chk_bans_removal_consistency',
			sql`(removed_at IS NULL AND removal_kind IS NULL) OR (removed_at IS NOT NULL AND removal_kind IS NOT NULL)`
		)
	]
);

export const comms = mysqlTable(
	'comms',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		steamId: varchar('steam_id', { length: 64 }),
		steamIdLegacy: varchar('steam_id_legacy', { length: 64 }),
		playerName: varchar('player_name', { length: 128 }).notNull(),
		commType: varchar('comm_type', { length: 16 }).notNull(),
		reasonId: int('reason_id', { unsigned: true }).references(() => banReasons.id, {
			onDelete: 'set null'
		}),
		reason: text('reason').notNull(),
		lengthSeconds: int('length_seconds', { unsigned: true }),
		isPermanent: boolean('is_permanent').notNull().default(false),
		endsAt: datetime('ends_at', { fsp: 3 }),
		adminId: int('admin_id', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		adminIp: varchar('admin_ip', { length: 45 }),
		source: varchar('source', { length: 128 }),
		removedAt: datetime('removed_at', { fsp: 3 }),
		removalKind: varchar('removal_kind', { length: 16 }),
		removedBy: int('removed_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		removalReason: text('removal_reason'),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_comms_legacy_id').on(t.legacyId),
		index('idx_comms_steam_active').on(t.steamId, t.removedAt, t.isPermanent, t.endsAt),
		index('idx_comms_status_active').on(t.removedAt, t.isPermanent, t.endsAt),
		index('idx_comms_created_at').on(t.createdAt),
		index('idx_comms_steam_created').on(t.steamId, t.createdAt),
		index('idx_comms_player_name').on(t.playerName),
		index('idx_comms_admin_id').on(t.adminId),
		index('idx_comms_reason_id').on(t.reasonId),
		check('chk_comms_type', sql`comm_type IN ('mute', 'gag', 'silence', 'unknown')`),
		check(
			'chk_comms_permanent_duration',
			sql`(is_permanent = 1 AND ends_at IS NULL AND length_seconds IS NULL) OR (is_permanent = 0 AND ends_at IS NOT NULL AND length_seconds IS NOT NULL AND length_seconds > 0)`
		),
		check('chk_comms_length_positive', sql`length_seconds IS NULL OR length_seconds > 0`),
		check('chk_comms_removal_kind', sql`removal_kind IS NULL OR removal_kind IN ('unbanned', 'deleted')`),
		check(
			'chk_comms_removal_consistency',
			sql`(removed_at IS NULL AND removal_kind IS NULL) OR (removed_at IS NOT NULL AND removal_kind IS NOT NULL)`
		)
	]
);

export const comments = mysqlTable(
	'comments',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		parentType: varchar('parent_type', { length: 16 }).notNull(),
		parentId: int('parent_id', { unsigned: true }).notNull(),
		authorAdminId: int('author_admin_id', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		authorName: varchar('author_name', { length: 64 }),
		body: text('body').notNull(),
		editedBy: int('edited_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		editedAt: datetime('edited_at', { fsp: 3 }),
		removedAt: datetime('removed_at', { fsp: 3 }),
		removedBy: int('removed_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_comments_legacy_id').on(t.legacyId),
		index('idx_comments_parent').on(t.parentType, t.parentId, t.createdAt),
		index('idx_comments_author').on(t.authorAdminId),
		index('idx_comments_created_at').on(t.createdAt),
		check(
			'chk_comments_parent_type',
			sql`parent_type IN ('ban', 'comm', 'submission', 'protest')`
		)
	]
);

export const playerNotes = mysqlTable(
	'player_notes',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		steamId: varchar('steam_id', { length: 64 }).notNull(),
		authorAdminId: int('author_admin_id', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		body: text('body').notNull(),
		removedAt: datetime('removed_at', { fsp: 3 }),
		removedBy: int('removed_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		removalReason: text('removal_reason'),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_player_notes_legacy_id').on(t.legacyId),
		index('idx_player_notes_steam').on(t.steamId, t.createdAt),
		index('idx_player_notes_author').on(t.authorAdminId)
	]
);

export const submissions = mysqlTable(
	'submissions',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		steamId: varchar('steam_id', { length: 64 }),
		playerIp: varchar('player_ip', { length: 45 }),
		playerName: varchar('player_name', { length: 128 }).notNull(),
		submitterName: varchar('submitter_name', { length: 128 }),
		submitterEmail: varchar('submitter_email', { length: 255 }).notNull(),
		submitterIp: varchar('submitter_ip', { length: 45 }),
		reason: text('reason').notNull(),
		source: varchar('source', { length: 128 }),
		status: varchar('status', { length: 16 }).notNull().default('open'),
		archivedAt: datetime('archived_at', { fsp: 3 }),
		archivedBy: int('archived_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_submissions_legacy_id').on(t.legacyId),
		index('idx_submissions_steam').on(t.steamId, t.createdAt),
		index('idx_submissions_status').on(t.status, t.createdAt),
		index('idx_submissions_created_at').on(t.createdAt),
		check(
			'chk_submissions_status',
			sql`status IN ('open', 'under_review', 'accepted', 'rejected', 'archived')`
		)
	]
);

export const protests = mysqlTable(
	'protests',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		banId: int('ban_id', { unsigned: true }).references(() => bans.id, {
			onDelete: 'set null'
		}),
		steamId: varchar('steam_id', { length: 64 }),
		submitterEmail: varchar('submitter_email', { length: 255 }).notNull(),
		submitterIp: varchar('submitter_ip', { length: 45 }),
		reason: text('reason').notNull(),
		status: varchar('status', { length: 16 }).notNull().default('open'),
		archivedAt: datetime('archived_at', { fsp: 3 }),
		archivedBy: int('archived_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_protests_legacy_id').on(t.legacyId),
		index('idx_protests_ban').on(t.banId),
		index('idx_protests_status').on(t.status, t.createdAt),
		index('idx_protests_created_at').on(t.createdAt),
		check(
			'chk_protests_status',
			sql`status IN ('open', 'under_review', 'accepted', 'rejected', 'archived')`
		)
	]
);

export const demos = mysqlTable(
	'demos',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyKey: varchar('legacy_key', { length: 64 }),
		banId: int('ban_id', { unsigned: true }).references(() => bans.id, {
			onDelete: 'set null'
		}),
		submissionId: int('submission_id', { unsigned: true }).references(() => submissions.id, {
			onDelete: 'set null'
		}),
		demoType: varchar('demo_type', { length: 16 }),
		storedFilename: varchar('stored_filename', { length: 255 }).notNull(),
		originalFilename: varchar('original_filename', { length: 255 }).notNull(),
		contentType: varchar('content_type', { length: 128 }),
		sizeBytes: int('size_bytes', { unsigned: true }),
		sha256: char('sha256', { length: 64 }),
		uploadedBy: int('uploaded_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		removedAt: datetime('removed_at', { fsp: 3 }),
		removedBy: int('removed_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		removalReason: text('removal_reason'),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_demos_legacy_key').on(t.legacyKey),
		index('idx_demos_ban').on(t.banId),
		index('idx_demos_submission').on(t.submissionId),
		index('idx_demos_created_at').on(t.createdAt)
	]
);

export const discordWebhooks = mysqlTable(
	'discord_webhooks',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		name: varchar('name', { length: 128 }).notNull(),
		urlEncrypted: text('url_encrypted').notNull(),
		urlHint: varchar('url_hint', { length: 64 }),
		enabled: boolean('enabled').notNull().default(true),
		events: json('events').$type<string[]>().notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		index('idx_discord_webhooks_enabled').on(t.enabled),
		check('chk_discord_webhooks_events_json', sql`json_valid(events)`)
	]
);

export const discordDeliveries = mysqlTable(
	'discord_deliveries',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		webhookId: int('webhook_id', { unsigned: true }).references(() => discordWebhooks.id, {
			onDelete: 'set null'
		}),
		eventType: varchar('event_type', { length: 64 }).notNull(),
		entityType: varchar('entity_type', { length: 32 }),
		entityId: int('entity_id', { unsigned: true }),
		payload: json('payload').$type<Record<string, unknown>>().notNull(),
		status: varchar('status', { length: 16 }).notNull().default('pending'),
		attempts: int('attempts', { unsigned: true }).notNull().default(0),
		nextAttemptAt: datetime('next_attempt_at', { fsp: 3 }),
		lastAttemptAt: datetime('last_attempt_at', { fsp: 3 }),
		deliveredAt: datetime('delivered_at', { fsp: 3 }),
		lockedBy: varchar('locked_by', { length: 64 }),
		lockedUntil: datetime('locked_until', { fsp: 3 }),
		responseStatus: int('response_status'),
		lastError: varchar('last_error', { length: 512 }),
		dedupeKey: varchar('dedupe_key', { length: 128 }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_discord_deliveries_dedupe').on(t.dedupeKey),
		index('idx_discord_deliveries_webhook').on(t.webhookId),
		index('idx_discord_deliveries_queue').on(t.status, t.nextAttemptAt),
		index('idx_discord_deliveries_entity').on(t.entityType, t.entityId),
		index('idx_discord_deliveries_created_at').on(t.createdAt),
		check(
			'chk_discord_deliveries_status',
			sql`status IN ('pending', 'delivered', 'failed', 'dead_letter')`
		),
		check('chk_discord_deliveries_payload_json', sql`json_valid(payload)`)
	]
);

export const mailOutbox = mysqlTable(
	'mail_outbox',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		kind: varchar('kind', { length: 32 }).notNull(),
		dedupeKey: varchar('dedupe_key', { length: 128 }),
		entityType: varchar('entity_type', { length: 32 }),
		entityId: int('entity_id', { unsigned: true }),
		recipient: varchar('recipient', { length: 255 }).notNull(),
		subject: varchar('subject', { length: 255 }).notNull(),
		body: text('body').notNull(),
		html: text('html'),
		status: varchar('status', { length: 16 }).notNull().default('pending'),
		attempts: int('attempts', { unsigned: true }).notNull().default(0),
		maxAttempts: int('max_attempts', { unsigned: true }).notNull().default(3),
		nextAttemptAt: datetime('next_attempt_at', { fsp: 3 }).notNull(),
		lastAttemptAt: datetime('last_attempt_at', { fsp: 3 }),
		deliveredAt: datetime('delivered_at', { fsp: 3 }),
		deadAt: datetime('dead_at', { fsp: 3 }),
		lockedBy: varchar('locked_by', { length: 64 }),
		lockedUntil: datetime('locked_until', { fsp: 3 }),
		lastErrorCode: varchar('last_error_code', { length: 64 }),
		lastResponseCode: int('last_response_code'),
		redactedAt: datetime('redacted_at', { fsp: 3 }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_mail_outbox_dedupe').on(t.dedupeKey),
		index('idx_mail_outbox_due').on(t.status, t.nextAttemptAt, t.lockedUntil),
		index('idx_mail_outbox_entity').on(t.entityType, t.entityId),
		index('idx_mail_outbox_created_at').on(t.createdAt),
		check(
			'chk_mail_outbox_status',
			sql`status IN ('pending', 'delivered', 'dead')`
		),
		check(
			'chk_mail_outbox_kind',
			sql`kind IN ('password_reset', 'test', 'submission_notification', 'protest_notification')`
		),
		check('chk_mail_outbox_max_attempts', sql`max_attempts > 0`),
		check('chk_mail_outbox_attempts', sql`attempts <= max_attempts`)
	]
);

export const settings = mysqlTable(
	'settings',
	{
		key: varchar('key', { length: 128 }).primaryKey(),
		value: text('value').notNull(),
		isSecret: boolean('is_secret').notNull().default(false),
		updatedBy: int('updated_by', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [index('idx_settings_updated_by').on(t.updatedBy)]
);

export const auditLog = mysqlTable(
	'audit_log',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		actorAdminId: int('actor_admin_id', { unsigned: true }).references(() => admins.id, {
			onDelete: 'set null'
		}),
		actorName: varchar('actor_name', { length: 64 }),
		severity: varchar('severity', { length: 16 }).notNull().default('info'),
		action: varchar('action', { length: 128 }),
		entityType: varchar('entity_type', { length: 32 }),
		entityId: int('entity_id', { unsigned: true }),
		message: text('message').notNull(),
		metadata: json('metadata').$type<Record<string, unknown>>(),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_audit_log_legacy_id').on(t.legacyId),
		index('idx_audit_log_actor').on(t.actorAdminId),
		index('idx_audit_log_severity').on(t.severity, t.createdAt),
		index('idx_audit_log_entity').on(t.entityType, t.entityId),
		index('idx_audit_log_created_at').on(t.createdAt),
		check('chk_audit_log_severity', sql`severity IN ('debug', 'info', 'warning', 'error', 'security')`),
		check('chk_audit_log_metadata_json', sql`metadata IS NULL OR json_valid(metadata)`)
	]
);

export const migrationRuns = mysqlTable(
	'migration_runs',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		kind: varchar('kind', { length: 32 }).notNull().default('legacy-import'),
		status: varchar('status', { length: 16 }).notNull(),
		startedAt: datetime('started_at', { fsp: 3 }).notNull(),
		finishedAt: datetime('finished_at', { fsp: 3 }),
		report: json('report').$type<Record<string, unknown>>(),
		errorSummary: text('error_summary'),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		index('idx_migration_runs_kind_status').on(t.kind, t.status),
		index('idx_migration_runs_started_at').on(t.startedAt),
		check('chk_migration_runs_status', sql`status IN ('running', 'complete', 'failed')`)
	]
);

export const legacySettingsArchive = mysqlTable(
	'legacy_settings_archive',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		legacyId: int('legacy_id', { unsigned: true }),
		settingKey: varchar('setting_key', { length: 128 }).notNull(),
		value: text('value'),
		isRedacted: boolean('is_redacted').notNull().default(false),
		archiveReason: varchar('archive_reason', { length: 32 }).notNull(),
		archivedAt: datetime('archived_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`)
	},
	(t) => [
		uniqueIndex('uq_legacy_settings_archive_legacy_id').on(t.legacyId),
		index('idx_legacy_settings_archive_key').on(t.settingKey),
		index('idx_legacy_settings_archive_archived_at').on(t.archivedAt)
	]
);

export const legacyArchive = mysqlTable(
	'legacy_archive',
	{
		id: int('id', { unsigned: true }).autoincrement().primaryKey(),
		sourceTable: varchar('source_table', { length: 64 }).notNull(),
		legacyPk: varchar('legacy_pk', { length: 128 }).notNull(),
		rowJson: json('row_json').$type<Record<string, unknown>>().notNull(),
		archivedAt: datetime('archived_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`)
	},
	(t) => [
		uniqueIndex('uq_legacy_archive_source_pk').on(t.sourceTable, t.legacyPk),
		index('idx_legacy_archive_source').on(t.sourceTable, t.archivedAt),
		check('chk_legacy_archive_row_json', sql`json_valid(row_json)`)
	]
);

export type Admin = typeof admins.$inferSelect;
export type AdminGroup = typeof adminGroups.$inferSelect;
export type Ban = typeof bans.$inferSelect;
export type Comm = typeof comms.$inferSelect;
export type Comment = typeof comments.$inferSelect;
export type PlayerNote = typeof playerNotes.$inferSelect;
export type Submission = typeof submissions.$inferSelect;
export type Protest = typeof protests.$inferSelect;
export type Demo = typeof demos.$inferSelect;
export type DiscordWebhook = typeof discordWebhooks.$inferSelect;
export type DiscordDelivery = typeof discordDeliveries.$inferSelect;
export type MailOutboxEntry = typeof mailOutbox.$inferSelect;
export type AuditLogEntry = typeof auditLog.$inferSelect;
export type MigrationRun = typeof migrationRuns.$inferSelect;
