CREATE TABLE `mail_outbox` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`kind` varchar(32) NOT NULL,
	`dedupe_key` varchar(128),
	`entity_type` varchar(32),
	`entity_id` int unsigned,
	`recipient` varchar(255) NOT NULL,
	`subject` varchar(255) NOT NULL,
	`body` text NOT NULL,
	`html` text,
	`status` varchar(16) NOT NULL DEFAULT 'pending',
	`attempts` int unsigned NOT NULL DEFAULT 0,
	`max_attempts` int unsigned NOT NULL DEFAULT 3,
	`next_attempt_at` datetime(3) NOT NULL,
	`last_attempt_at` datetime(3),
	`delivered_at` datetime(3),
	`dead_at` datetime(3),
	`locked_by` varchar(64),
	`locked_until` datetime(3),
	`last_error_code` varchar(64),
	`last_response_code` int,
	`redacted_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `mail_outbox_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_mail_outbox_dedupe` UNIQUE(`dedupe_key`),
	CONSTRAINT `chk_mail_outbox_status` CHECK(status IN ('pending', 'delivered', 'dead')),
	CONSTRAINT `chk_mail_outbox_kind` CHECK(kind IN ('password_reset', 'test', 'submission_notification', 'protest_notification')),
	CONSTRAINT `chk_mail_outbox_max_attempts` CHECK(max_attempts > 0),
	CONSTRAINT `chk_mail_outbox_attempts` CHECK(attempts <= max_attempts)
);
--> statement-breakpoint
CREATE INDEX `idx_mail_outbox_due` ON `mail_outbox` (`status`,`next_attempt_at`,`locked_until`);--> statement-breakpoint
CREATE INDEX `idx_mail_outbox_entity` ON `mail_outbox` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `idx_mail_outbox_created_at` ON `mail_outbox` (`created_at`);