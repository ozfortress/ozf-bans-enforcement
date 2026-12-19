CREATE TABLE `admin_group_members` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`admin_id` int unsigned NOT NULL,
	`group_id` int unsigned NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `admin_group_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_admin_group_members_pair` UNIQUE(`admin_id`,`group_id`)
);
--> statement-breakpoint
CREATE TABLE `admin_groups` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`name` varchar(128) NOT NULL,
	`capabilities` json NOT NULL,
	`is_owner` boolean NOT NULL DEFAULT false,
	`position` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `admin_groups_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_admin_groups_name` UNIQUE(`name`),
	CONSTRAINT `uq_admin_groups_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_admin_groups_capabilities_json` CHECK(json_valid(capabilities))
);
--> statement-breakpoint
CREATE TABLE `admins` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`username` varchar(64) NOT NULL,
	`email` varchar(255) NOT NULL,
	`password_hash` varchar(255) NOT NULL,
	`capabilities` json NOT NULL,
	`is_owner` boolean NOT NULL DEFAULT false,
	`immunity` int unsigned NOT NULL DEFAULT 0,
	`is_active` boolean NOT NULL DEFAULT true,
	`failed_login_attempts` int unsigned NOT NULL DEFAULT 0,
	`locked_until` datetime(3),
	`last_login_at` datetime(3),
	`password_changed_at` datetime(3),
	`removed_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `admins_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_admins_username` UNIQUE(`username`),
	CONSTRAINT `uq_admins_email` UNIQUE(`email`),
	CONSTRAINT `uq_admins_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_admins_capabilities_json` CHECK(json_valid(capabilities))
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`actor_admin_id` int unsigned,
	`actor_name` varchar(64),
	`severity` varchar(16) NOT NULL DEFAULT 'info',
	`action` varchar(128),
	`entity_type` varchar(32),
	`entity_id` int unsigned,
	`message` text NOT NULL,
	`metadata` json,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `audit_log_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_audit_log_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_audit_log_severity` CHECK(severity IN ('debug', 'info', 'warning', 'error', 'security')),
	CONSTRAINT `chk_audit_log_metadata_json` CHECK(metadata IS NULL OR json_valid(metadata))
);
--> statement-breakpoint
CREATE TABLE `ban_reasons` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`label` varchar(128) NOT NULL,
	`description` varchar(255),
	`is_active` boolean NOT NULL DEFAULT true,
	`position` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `ban_reasons_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_ban_reasons_label` UNIQUE(`label`)
);
--> statement-breakpoint
CREATE TABLE `bans` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`target_type` varchar(16) NOT NULL DEFAULT 'steam',
	`steam_id` varchar(64),
	`steam_id_legacy` varchar(64),
	`player_ip` varchar(45),
	`player_ip_legacy` varchar(64),
	`player_name` varchar(128) NOT NULL,
	`reason_id` int unsigned,
	`reason` text NOT NULL,
	`length_seconds` int unsigned,
	`is_permanent` boolean NOT NULL DEFAULT false,
	`ends_at` datetime(3),
	`admin_id` int unsigned,
	`admin_ip` varchar(45),
	`source` varchar(128),
	`country` varchar(8),
	`removed_at` datetime(3),
	`removal_kind` varchar(16),
	`removed_by` int unsigned,
	`removal_reason` text,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bans_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_bans_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_bans_target_type` CHECK(target_type IN ('steam', 'ip')),
	CONSTRAINT `chk_bans_permanent_duration` CHECK((is_permanent = 1 AND ends_at IS NULL AND length_seconds IS NULL) OR (is_permanent = 0 AND ends_at IS NOT NULL AND length_seconds IS NOT NULL AND length_seconds > 0)),
	CONSTRAINT `chk_bans_length_positive` CHECK(length_seconds IS NULL OR length_seconds > 0),
	CONSTRAINT `chk_bans_removal_kind` CHECK(removal_kind IS NULL OR removal_kind IN ('unbanned', 'deleted')),
	CONSTRAINT `chk_bans_removal_consistency` CHECK((removed_at IS NULL AND removal_kind IS NULL) OR (removed_at IS NOT NULL AND removal_kind IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `comments` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`parent_type` varchar(16) NOT NULL,
	`parent_id` int unsigned NOT NULL,
	`author_admin_id` int unsigned,
	`author_name` varchar(64),
	`body` text NOT NULL,
	`edited_by` int unsigned,
	`edited_at` datetime(3),
	`removed_at` datetime(3),
	`removed_by` int unsigned,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `comments_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_comments_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_comments_parent_type` CHECK(parent_type IN ('ban', 'comm', 'submission', 'protest'))
);
--> statement-breakpoint
CREATE TABLE `comms` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`steam_id` varchar(64),
	`steam_id_legacy` varchar(64),
	`player_name` varchar(128) NOT NULL,
	`comm_type` varchar(16) NOT NULL,
	`reason_id` int unsigned,
	`reason` text NOT NULL,
	`length_seconds` int unsigned,
	`is_permanent` boolean NOT NULL DEFAULT false,
	`ends_at` datetime(3),
	`admin_id` int unsigned,
	`admin_ip` varchar(45),
	`source` varchar(128),
	`removed_at` datetime(3),
	`removal_kind` varchar(16),
	`removed_by` int unsigned,
	`removal_reason` text,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `comms_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_comms_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_comms_type` CHECK(comm_type IN ('mute', 'gag', 'silence', 'unknown')),
	CONSTRAINT `chk_comms_permanent_duration` CHECK((is_permanent = 1 AND ends_at IS NULL AND length_seconds IS NULL) OR (is_permanent = 0 AND ends_at IS NOT NULL AND length_seconds IS NOT NULL AND length_seconds > 0)),
	CONSTRAINT `chk_comms_length_positive` CHECK(length_seconds IS NULL OR length_seconds > 0),
	CONSTRAINT `chk_comms_removal_kind` CHECK(removal_kind IS NULL OR removal_kind IN ('unbanned', 'deleted')),
	CONSTRAINT `chk_comms_removal_consistency` CHECK((removed_at IS NULL AND removal_kind IS NULL) OR (removed_at IS NOT NULL AND removal_kind IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `demos` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_key` varchar(64),
	`ban_id` int unsigned,
	`submission_id` int unsigned,
	`demo_type` varchar(16),
	`stored_filename` varchar(255) NOT NULL,
	`original_filename` varchar(255) NOT NULL,
	`content_type` varchar(128),
	`size_bytes` int unsigned,
	`sha256` char(64),
	`uploaded_by` int unsigned,
	`removed_at` datetime(3),
	`removed_by` int unsigned,
	`removal_reason` text,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `demos_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_demos_legacy_key` UNIQUE(`legacy_key`)
);
--> statement-breakpoint
CREATE TABLE `discord_deliveries` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`webhook_id` int unsigned,
	`event_type` varchar(64) NOT NULL,
	`entity_type` varchar(32),
	`entity_id` int unsigned,
	`payload` json NOT NULL,
	`status` varchar(16) NOT NULL DEFAULT 'pending',
	`attempts` int unsigned NOT NULL DEFAULT 0,
	`next_attempt_at` datetime(3),
	`last_attempt_at` datetime(3),
	`delivered_at` datetime(3),
	`locked_by` varchar(64),
	`locked_until` datetime(3),
	`response_status` int,
	`last_error` varchar(512),
	`dedupe_key` varchar(128),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `discord_deliveries_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_discord_deliveries_dedupe` UNIQUE(`dedupe_key`),
	CONSTRAINT `chk_discord_deliveries_status` CHECK(status IN ('pending', 'delivered', 'failed', 'dead_letter')),
	CONSTRAINT `chk_discord_deliveries_payload_json` CHECK(json_valid(payload))
);
--> statement-breakpoint
CREATE TABLE `discord_webhooks` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(128) NOT NULL,
	`url_encrypted` text NOT NULL,
	`url_hint` varchar(64),
	`enabled` boolean NOT NULL DEFAULT true,
	`events` json NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `discord_webhooks_id` PRIMARY KEY(`id`),
	CONSTRAINT `chk_discord_webhooks_events_json` CHECK(json_valid(events))
);
--> statement-breakpoint
CREATE TABLE `duration_presets` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(64) NOT NULL,
	`label` varchar(128) NOT NULL,
	`length_seconds` int unsigned NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`position` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `duration_presets_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_duration_presets_name` UNIQUE(`name`),
	CONSTRAINT `chk_duration_presets_positive_length` CHECK(length_seconds > 0)
);
--> statement-breakpoint
CREATE TABLE `legacy_archive` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`source_table` varchar(64) NOT NULL,
	`legacy_pk` varchar(128) NOT NULL,
	`row_json` json NOT NULL,
	`archived_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `legacy_archive_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_legacy_archive_source_pk` UNIQUE(`source_table`,`legacy_pk`),
	CONSTRAINT `chk_legacy_archive_row_json` CHECK(json_valid(row_json))
);
--> statement-breakpoint
CREATE TABLE `legacy_settings_archive` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`setting_key` varchar(128) NOT NULL,
	`value` text,
	`is_redacted` boolean NOT NULL DEFAULT false,
	`archive_reason` varchar(32) NOT NULL,
	`archived_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `legacy_settings_archive_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_legacy_settings_archive_legacy_id` UNIQUE(`legacy_id`)
);
--> statement-breakpoint
CREATE TABLE `migration_runs` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`kind` varchar(32) NOT NULL DEFAULT 'legacy-import',
	`status` varchar(16) NOT NULL,
	`started_at` datetime(3) NOT NULL,
	`finished_at` datetime(3),
	`report` json,
	`error_summary` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `migration_runs_id` PRIMARY KEY(`id`),
	CONSTRAINT `chk_migration_runs_status` CHECK(status IN ('running', 'complete', 'failed'))
);
--> statement-breakpoint
CREATE TABLE `password_reset_tokens` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`admin_id` int unsigned NOT NULL,
	`token_hash` char(64) NOT NULL,
	`expires_at` datetime(3) NOT NULL,
	`used_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `password_reset_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_password_reset_tokens_hash` UNIQUE(`token_hash`)
);
--> statement-breakpoint
CREATE TABLE `player_notes` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`steam_id` varchar(64) NOT NULL,
	`author_admin_id` int unsigned,
	`body` text NOT NULL,
	`removed_at` datetime(3),
	`removed_by` int unsigned,
	`removal_reason` text,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `player_notes_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_player_notes_legacy_id` UNIQUE(`legacy_id`)
);
--> statement-breakpoint
CREATE TABLE `protests` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`ban_id` int unsigned,
	`steam_id` varchar(64),
	`submitter_email` varchar(255) NOT NULL,
	`submitter_ip` varchar(45),
	`reason` text NOT NULL,
	`status` varchar(16) NOT NULL DEFAULT 'open',
	`archived_at` datetime(3),
	`archived_by` int unsigned,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `protests_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_protests_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_protests_status` CHECK(status IN ('open', 'under_review', 'accepted', 'rejected', 'archived'))
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`admin_id` int unsigned NOT NULL,
	`token_hash` char(64) NOT NULL,
	`remember_me` boolean NOT NULL DEFAULT false,
	`expires_at` datetime(3) NOT NULL,
	`last_seen_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_sessions_token_hash` UNIQUE(`token_hash`)
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` varchar(128) NOT NULL,
	`value` text NOT NULL,
	`is_secret` boolean NOT NULL DEFAULT false,
	`updated_by` int unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `settings_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `submissions` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`legacy_id` int unsigned,
	`steam_id` varchar(64),
	`player_ip` varchar(45),
	`player_name` varchar(128) NOT NULL,
	`submitter_name` varchar(128),
	`submitter_email` varchar(255) NOT NULL,
	`submitter_ip` varchar(45),
	`reason` text NOT NULL,
	`source` varchar(128),
	`status` varchar(16) NOT NULL DEFAULT 'open',
	`archived_at` datetime(3),
	`archived_by` int unsigned,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `submissions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_submissions_legacy_id` UNIQUE(`legacy_id`),
	CONSTRAINT `chk_submissions_status` CHECK(status IN ('open', 'under_review', 'accepted', 'rejected', 'archived'))
);
--> statement-breakpoint
ALTER TABLE `admin_group_members` ADD CONSTRAINT `admin_group_members_admin_id_admins_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admin_group_members` ADD CONSTRAINT `admin_group_members_group_id_admin_groups_id_fk` FOREIGN KEY (`group_id`) REFERENCES `admin_groups`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_actor_admin_id_admins_id_fk` FOREIGN KEY (`actor_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bans` ADD CONSTRAINT `bans_reason_id_ban_reasons_id_fk` FOREIGN KEY (`reason_id`) REFERENCES `ban_reasons`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bans` ADD CONSTRAINT `bans_admin_id_admins_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bans` ADD CONSTRAINT `bans_removed_by_admins_id_fk` FOREIGN KEY (`removed_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comments` ADD CONSTRAINT `comments_author_admin_id_admins_id_fk` FOREIGN KEY (`author_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comments` ADD CONSTRAINT `comments_edited_by_admins_id_fk` FOREIGN KEY (`edited_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comments` ADD CONSTRAINT `comments_removed_by_admins_id_fk` FOREIGN KEY (`removed_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comms` ADD CONSTRAINT `comms_reason_id_ban_reasons_id_fk` FOREIGN KEY (`reason_id`) REFERENCES `ban_reasons`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comms` ADD CONSTRAINT `comms_admin_id_admins_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `comms` ADD CONSTRAINT `comms_removed_by_admins_id_fk` FOREIGN KEY (`removed_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `demos` ADD CONSTRAINT `demos_ban_id_bans_id_fk` FOREIGN KEY (`ban_id`) REFERENCES `bans`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `demos` ADD CONSTRAINT `demos_submission_id_submissions_id_fk` FOREIGN KEY (`submission_id`) REFERENCES `submissions`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `demos` ADD CONSTRAINT `demos_uploaded_by_admins_id_fk` FOREIGN KEY (`uploaded_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `demos` ADD CONSTRAINT `demos_removed_by_admins_id_fk` FOREIGN KEY (`removed_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `discord_deliveries` ADD CONSTRAINT `discord_deliveries_webhook_id_discord_webhooks_id_fk` FOREIGN KEY (`webhook_id`) REFERENCES `discord_webhooks`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `password_reset_tokens` ADD CONSTRAINT `password_reset_tokens_admin_id_admins_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `player_notes` ADD CONSTRAINT `player_notes_author_admin_id_admins_id_fk` FOREIGN KEY (`author_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `player_notes` ADD CONSTRAINT `player_notes_removed_by_admins_id_fk` FOREIGN KEY (`removed_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `protests` ADD CONSTRAINT `protests_ban_id_bans_id_fk` FOREIGN KEY (`ban_id`) REFERENCES `bans`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `protests` ADD CONSTRAINT `protests_archived_by_admins_id_fk` FOREIGN KEY (`archived_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_admin_id_admins_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `settings` ADD CONSTRAINT `settings_updated_by_admins_id_fk` FOREIGN KEY (`updated_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `submissions` ADD CONSTRAINT `submissions_archived_by_admins_id_fk` FOREIGN KEY (`archived_by`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_admin_group_members_group` ON `admin_group_members` (`group_id`);--> statement-breakpoint
CREATE INDEX `idx_admin_groups_position` ON `admin_groups` (`position`);--> statement-breakpoint
CREATE INDEX `idx_admins_active` ON `admins` (`is_active`);--> statement-breakpoint
CREATE INDEX `idx_audit_log_actor` ON `audit_log` (`actor_admin_id`);--> statement-breakpoint
CREATE INDEX `idx_audit_log_severity` ON `audit_log` (`severity`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_audit_log_entity` ON `audit_log` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `idx_audit_log_created_at` ON `audit_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_ban_reasons_active_position` ON `ban_reasons` (`is_active`,`position`);--> statement-breakpoint
CREATE INDEX `idx_bans_steam_active` ON `bans` (`steam_id`,`removed_at`,`is_permanent`,`ends_at`);--> statement-breakpoint
CREATE INDEX `idx_bans_ip_active` ON `bans` (`player_ip`,`removed_at`,`is_permanent`,`ends_at`);--> statement-breakpoint
CREATE INDEX `idx_bans_status_active` ON `bans` (`removed_at`,`is_permanent`,`ends_at`);--> statement-breakpoint
CREATE INDEX `idx_bans_created_at` ON `bans` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_bans_steam_created` ON `bans` (`steam_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_bans_player_name` ON `bans` (`player_name`);--> statement-breakpoint
CREATE INDEX `idx_bans_admin_id` ON `bans` (`admin_id`);--> statement-breakpoint
CREATE INDEX `idx_bans_reason_id` ON `bans` (`reason_id`);--> statement-breakpoint
CREATE INDEX `idx_comments_parent` ON `comments` (`parent_type`,`parent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_comments_author` ON `comments` (`author_admin_id`);--> statement-breakpoint
CREATE INDEX `idx_comments_created_at` ON `comments` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_comms_steam_active` ON `comms` (`steam_id`,`removed_at`,`is_permanent`,`ends_at`);--> statement-breakpoint
CREATE INDEX `idx_comms_status_active` ON `comms` (`removed_at`,`is_permanent`,`ends_at`);--> statement-breakpoint
CREATE INDEX `idx_comms_created_at` ON `comms` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_comms_steam_created` ON `comms` (`steam_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_comms_player_name` ON `comms` (`player_name`);--> statement-breakpoint
CREATE INDEX `idx_comms_admin_id` ON `comms` (`admin_id`);--> statement-breakpoint
CREATE INDEX `idx_comms_reason_id` ON `comms` (`reason_id`);--> statement-breakpoint
CREATE INDEX `idx_demos_ban` ON `demos` (`ban_id`);--> statement-breakpoint
CREATE INDEX `idx_demos_submission` ON `demos` (`submission_id`);--> statement-breakpoint
CREATE INDEX `idx_demos_created_at` ON `demos` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_discord_deliveries_webhook` ON `discord_deliveries` (`webhook_id`);--> statement-breakpoint
CREATE INDEX `idx_discord_deliveries_queue` ON `discord_deliveries` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `idx_discord_deliveries_entity` ON `discord_deliveries` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `idx_discord_deliveries_created_at` ON `discord_deliveries` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_discord_webhooks_enabled` ON `discord_webhooks` (`enabled`);--> statement-breakpoint
CREATE INDEX `idx_duration_presets_active_position` ON `duration_presets` (`is_active`,`position`);--> statement-breakpoint
CREATE INDEX `idx_legacy_archive_source` ON `legacy_archive` (`source_table`,`archived_at`);--> statement-breakpoint
CREATE INDEX `idx_legacy_settings_archive_key` ON `legacy_settings_archive` (`setting_key`);--> statement-breakpoint
CREATE INDEX `idx_legacy_settings_archive_archived_at` ON `legacy_settings_archive` (`archived_at`);--> statement-breakpoint
CREATE INDEX `idx_migration_runs_kind_status` ON `migration_runs` (`kind`,`status`);--> statement-breakpoint
CREATE INDEX `idx_migration_runs_started_at` ON `migration_runs` (`started_at`);--> statement-breakpoint
CREATE INDEX `idx_password_reset_tokens_admin` ON `password_reset_tokens` (`admin_id`);--> statement-breakpoint
CREATE INDEX `idx_password_reset_tokens_expires` ON `password_reset_tokens` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_player_notes_steam` ON `player_notes` (`steam_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_player_notes_author` ON `player_notes` (`author_admin_id`);--> statement-breakpoint
CREATE INDEX `idx_protests_ban` ON `protests` (`ban_id`);--> statement-breakpoint
CREATE INDEX `idx_protests_status` ON `protests` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_protests_created_at` ON `protests` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_sessions_admin` ON `sessions` (`admin_id`);--> statement-breakpoint
CREATE INDEX `idx_sessions_expires` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_settings_updated_by` ON `settings` (`updated_by`);--> statement-breakpoint
CREATE INDEX `idx_submissions_steam` ON `submissions` (`steam_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_submissions_status` ON `submissions` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_submissions_created_at` ON `submissions` (`created_at`);