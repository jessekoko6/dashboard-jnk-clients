CREATE TABLE `users` (
  `id` int NOT NULL AUTO_INCREMENT,
  `open_id` varchar(255) NOT NULL,
  `email` varchar(255) NOT NULL,
  `name` varchar(255) NULL,
  `avatar_url` text NULL,
  `last_signed_in` datetime NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `users_open_id` (`open_id`),
  UNIQUE KEY `users_email` (`email`)
);
--> statement-breakpoint
CREATE TABLE `retention_memberships` (
  `id` int NOT NULL AUTO_INCREMENT,
  `email` varchar(255) NOT NULL,
  `role` enum('head_coach','coach') NOT NULL DEFAULT 'coach',
  `active` tinyint NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `memberships_email` (`email`)
);
--> statement-breakpoint
CREATE TABLE `clients` (
  `id` int NOT NULL AUTO_INCREMENT,
  `ghl_contact_id` varchar(64) NULL,
  `trainerize_user_id` varchar(64) NULL,
  `first_name` varchar(120) NOT NULL DEFAULT '',
  `last_name` varchar(120) NOT NULL DEFAULT '',
  `email` varchar(255) NULL,
  `phone` varchar(64) NULL,
  `status` varchar(32) NOT NULL DEFAULT 'active',
  `coach_name` varchar(255) NULL,
  `program_name` varchar(255) NULL,
  `started_on` date NULL,
  `ends_on` date NULL,
  `tags` json NULL,
  `custom_fields` json NULL,
  `risk_level` enum('clear','watch','at_risk') NOT NULL DEFAULT 'clear',
  `risk_summary` varchar(500) NULL,
  `last_check_in_at` datetime NULL,
  `last_activity_at` datetime NULL,
  `last_message_at` datetime NULL,
  `roster_synced_at` datetime NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `clients_ghl` (`ghl_contact_id`),
  UNIQUE KEY `clients_tz` (`trainerize_user_id`),
  KEY `clients_risk` (`risk_level`),
  KEY `clients_status` (`status`)
);
--> statement-breakpoint
CREATE TABLE `check_in_cycles` (
  `id` int NOT NULL AUTO_INCREMENT,
  `client_id` int NOT NULL,
  `cycle_date` date NOT NULL,
  `cycle_key` varchar(160) NOT NULL,
  `opened_at` datetime NOT NULL,
  `due_at` datetime NOT NULL,
  `status` enum('open','completed','missed') NOT NULL DEFAULT 'open',
  `source` varchar(32) NULL,
  `event_id` varchar(191) NULL,
  `completed_at` datetime NULL,
  `missed_at` datetime NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `cycles_key` (`cycle_key`),
  UNIQUE KEY `cycles_event` (`event_id`),
  KEY `cycles_client` (`client_id`),
  CONSTRAINT `fk_cycles_client` FOREIGN KEY (`client_id`) REFERENCES `clients` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `risk_cases` (
  `id` int NOT NULL AUTO_INCREMENT,
  `client_id` int NOT NULL,
  `status` enum('open','watching','resolved') NOT NULL DEFAULT 'open',
  `severity` enum('watch','at_risk') NOT NULL DEFAULT 'watch',
  `reason` varchar(500) NOT NULL,
  `signals` json NULL,
  `opened_at` datetime NOT NULL,
  `resolved_at` datetime NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `cases_client` (`client_id`),
  KEY `cases_status` (`status`),
  CONSTRAINT `fk_cases_client` FOREIGN KEY (`client_id`) REFERENCES `clients` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `follow_up_tasks` (
  `id` int NOT NULL AUTO_INCREMENT,
  `client_id` int NOT NULL,
  `case_id` int NULL,
  `assignee_email` varchar(255) NULL,
  `title` varchar(255) NOT NULL,
  `notes` text NULL,
  `due_at` datetime NULL,
  `status` enum('open','done','snoozed') NOT NULL DEFAULT 'open',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `tasks_status` (`status`),
  KEY `tasks_client` (`client_id`),
  CONSTRAINT `fk_tasks_client` FOREIGN KEY (`client_id`) REFERENCES `clients` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `check_in_insights` (
  `id` int NOT NULL AUTO_INCREMENT,
  `client_id` int NOT NULL,
  `cycle_id` int NULL,
  `kind` varchar(32) NOT NULL,
  `body` text NOT NULL,
  `model` varchar(64) NULL,
  `degraded` tinyint NOT NULL DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `insights_client` (`client_id`),
  CONSTRAINT `fk_insights_client` FOREIGN KEY (`client_id`) REFERENCES `clients` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `message_drafts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `client_id` int NOT NULL,
  `task_id` int NULL,
  `body` text NOT NULL,
  `status` enum('draft','copied','discarded') NOT NULL DEFAULT 'draft',
  `model` varchar(64) NULL,
  `degraded` tinyint NOT NULL DEFAULT 0,
  `created_by` varchar(255) NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `drafts_client` (`client_id`),
  CONSTRAINT `fk_drafts_client` FOREIGN KEY (`client_id`) REFERENCES `clients` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `trainerize_messages` (
  `id` int NOT NULL AUTO_INCREMENT,
  `external_message_id` varchar(64) NOT NULL,
  `thread_id` varchar(64) NULL,
  `client_id` int NULL,
  `trainerize_user_id` varchar(64) NULL,
  `direction` varchar(16) NOT NULL DEFAULT 'in',
  `body` text NULL,
  `from_name` varchar(255) NULL,
  `received_at` datetime NULL,
  `raw` json NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `tz_msg` (`external_message_id`),
  KEY `tz_msg_client` (`client_id`)
);
--> statement-breakpoint
CREATE TABLE `activity_snapshots` (
  `id` int NOT NULL AUTO_INCREMENT,
  `client_id` int NOT NULL,
  `snapshot_date` date NOT NULL,
  `workouts_completed` int NOT NULL DEFAULT 0,
  `last_workout_at` datetime NULL,
  `raw` json NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `activity_client_day` (`client_id`, `snapshot_date`),
  CONSTRAINT `fk_activity_client` FOREIGN KEY (`client_id`) REFERENCES `clients` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sync_runs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `job_name` varchar(64) NOT NULL,
  `status` enum('running','ok','skipped','error') NOT NULL,
  `detail` text NULL,
  `started_at` datetime NOT NULL,
  `finished_at` datetime NULL,
  PRIMARY KEY (`id`),
  KEY `sync_job` (`job_name`, `started_at`)
);
--> statement-breakpoint
CREATE TABLE `webhook_events` (
  `id` int NOT NULL AUTO_INCREMENT,
  `source` varchar(32) NOT NULL,
  `event_id` varchar(191) NOT NULL,
  `payload` json NULL,
  `received_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `webhook_event` (`source`, `event_id`)
);
