CREATE TABLE `retention_activity_aggregates` (
	`id` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`source` varchar(64) NOT NULL,
	`periodStart` varchar(10) NOT NULL,
	`periodEnd` varchar(10) NOT NULL,
	`trackedWorkouts` int NOT NULL DEFAULT 0,
	`pastScheduledWorkouts` int NOT NULL DEFAULT 0,
	`trackedCardio` int NOT NULL DEFAULT 0,
	`pastScheduledCardio` int NOT NULL DEFAULT 0,
	`observedAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_activity_aggregates_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_activity_aggregates_client_period_unique` UNIQUE(`clientId`,`source`,`periodStart`,`periodEnd`)
);
--> statement-breakpoint
CREATE TABLE `retention_cases` (
	`id` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`coachId` varchar(128) NOT NULL,
	`riskLevel` enum('GREEN','YELLOW','RED','INSUFFICIENT DATA') NOT NULL,
	`status` enum('Newly flagged','Outreach required','Awaiting response','Follow-up required','Improving','Resolved','Escalated') NOT NULL,
	`reason` text NOT NULL,
	`recommendedAction` text NOT NULL,
	`barrier` varchar(500) NOT NULL DEFAULT 'Unknown',
	`confidence` enum('High','Medium','Low') NOT NULL,
	`pattern` enum('isolated','repeated','worsening','resolved','unknown') NOT NULL,
	`flaggedAt` timestamp NOT NULL,
	`followUpDue` timestamp,
	`startDate` timestamp,
	`endDate` timestamp,
	`cadence` enum('weekly','biweekly','monthly','unknown') NOT NULL DEFAULT 'unknown',
	`consecutiveMisses` int NOT NULL DEFAULT 0,
	`escalationRequired` boolean NOT NULL DEFAULT false,
	`confirmedIntent` text,
	`suggestedMessage` text,
	`assessmentSource` enum('rules','AI-assisted','coach-confirmed') NOT NULL DEFAULT 'rules',
	`requestedSpace` boolean NOT NULL DEFAULT false,
	`profileUrl` varchar(1024),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_cases_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_cases_client_unique` UNIQUE(`clientId`)
);
--> statement-breakpoint
CREATE TABLE `retention_checkin_cycles` (
	`id` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`sourceCycleId` varchar(191),
	`cycleKey` varchar(255) NOT NULL,
	`dueAt` timestamp NOT NULL,
	`openedAt` timestamp NOT NULL,
	`status` enum('scheduled','completed','missed','late','unknown') NOT NULL DEFAULT 'scheduled',
	`submittedAt` timestamp,
	`submittedTimestampKnown` boolean NOT NULL DEFAULT false,
	`cadence` enum('weekly','biweekly','monthly','unknown') NOT NULL DEFAULT 'unknown',
	`expectedSurveyId` varchar(64),
	`source` varchar(64) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_checkin_cycles_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_checkin_cycles_client_key_unique` UNIQUE(`clientId`,`cycleKey`)
);
--> statement-breakpoint
CREATE TABLE `retention_client_source_ids` (
	`id` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`source` varchar(64) NOT NULL,
	`externalId` varchar(191) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `retention_client_source_ids_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_client_source_ids_source_external_unique` UNIQUE(`source`,`externalId`)
);
--> statement-breakpoint
CREATE TABLE `retention_clients` (
	`id` varchar(40) NOT NULL,
	`displayName` varchar(320) NOT NULL,
	`email` varchar(320),
	`coachId` varchar(128) NOT NULL,
	`cadence` enum('weekly','biweekly','monthly','unknown') NOT NULL DEFAULT 'unknown',
	`eligibility` enum('active','paused','cancelled','completed','unknown') NOT NULL DEFAULT 'unknown',
	`startDate` timestamp,
	`endDate` timestamp,
	`sourceSnapshot` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_clients_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `retention_evidence` (
	`id` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`caseId` varchar(40),
	`sourceEventId` varchar(40),
	`at` timestamp NOT NULL,
	`type` varchar(80) NOT NULL,
	`summary` text NOT NULL,
	`source` varchar(80) NOT NULL,
	`confirmed` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `retention_evidence_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_evidence_source_event_unique` UNIQUE(`sourceEventId`)
);
--> statement-breakpoint
CREATE TABLE `retention_followup_tasks` (
	`id` varchar(40) NOT NULL,
	`caseId` varchar(40) NOT NULL,
	`stage` enum('initial','follow_up','final_follow_up','head_review') NOT NULL,
	`dueAt` timestamp NOT NULL,
	`title` varchar(320) NOT NULL,
	`state` enum('open','done','cancelled') NOT NULL DEFAULT 'open',
	`completedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_followup_tasks_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_followup_tasks_case_stage_unique` UNIQUE(`caseId`,`stage`)
);
--> statement-breakpoint
CREATE TABLE `retention_interventions` (
	`id` varchar(40) NOT NULL,
	`caseId` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`at` timestamp NOT NULL,
	`kind` varchar(80) NOT NULL,
	`note` text NOT NULL,
	`author` varchar(160) NOT NULL,
	`outcome` varchar(120),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `retention_interventions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `retention_memberships` (
	`id` varchar(40) NOT NULL,
	`userId` int,
	`email` varchar(320) NOT NULL,
	`name` varchar(160) NOT NULL,
	`role` enum('head_coach','coach','pending') NOT NULL DEFAULT 'pending',
	`coachId` varchar(128),
	`approvedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_memberships_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_memberships_email_unique` UNIQUE(`email`),
	CONSTRAINT `retention_memberships_user_unique` UNIQUE(`userId`),
	CONSTRAINT `retention_memberships_coach_unique` UNIQUE(`coachId`)
);
--> statement-breakpoint
CREATE TABLE `retention_outcomes` (
	`id` varchar(40) NOT NULL,
	`caseId` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`kind` varchar(80) NOT NULL,
	`note` text,
	`confirmed` boolean NOT NULL DEFAULT true,
	`occurredAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `retention_outcomes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `retention_schedule_tasks` (
	`id` varchar(40) NOT NULL,
	`taskUid` varchar(191) NOT NULL,
	`name` varchar(160) NOT NULL,
	`kind` varchar(80) NOT NULL,
	`active` boolean NOT NULL DEFAULT true,
	`lastRunAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_schedule_tasks_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_schedule_tasks_uid_unique` UNIQUE(`taskUid`),
	CONSTRAINT `retention_schedule_tasks_name_unique` UNIQUE(`name`)
);
--> statement-breakpoint
CREATE TABLE `retention_settings` (
	`key` varchar(160) NOT NULL,
	`value` json NOT NULL,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_settings_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `retention_source_events` (
	`id` varchar(40) NOT NULL,
	`source` varchar(64) NOT NULL,
	`eventId` varchar(191),
	`eventKind` enum('client_updated','cycle_opened','checkin_completed','checkin_missed') NOT NULL,
	`semanticKey` varchar(255) NOT NULL,
	`clientId` varchar(40),
	`cycleId` varchar(40),
	`occurredAt` timestamp NOT NULL,
	`payload` json NOT NULL,
	`receivedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `retention_source_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_source_events_event_id_unique` UNIQUE(`eventId`),
	CONSTRAINT `retention_source_events_semantic_unique` UNIQUE(`source`,`eventKind`,`semanticKey`)
);
--> statement-breakpoint
CREATE TABLE `retention_source_health` (
	`id` varchar(40) NOT NULL,
	`source` varchar(64) NOT NULL,
	`status` enum('awaiting_setup','configured','healthy','stale','error') NOT NULL,
	`lastSuccessAt` timestamp,
	`description` text NOT NULL,
	`lastError` text,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_source_health_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_source_health_source_unique` UNIQUE(`source`)
);
--> statement-breakpoint
CREATE TABLE `retention_sync_runs` (
	`id` varchar(40) NOT NULL,
	`source` varchar(64) NOT NULL,
	`runKind` varchar(80) NOT NULL,
	`status` enum('started','succeeded','partial','failed','pending') NOT NULL,
	`startedAt` timestamp NOT NULL,
	`finishedAt` timestamp,
	`recordsRead` int NOT NULL DEFAULT 0,
	`safeDetail` text,
	CONSTRAINT `retention_sync_runs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `retention_webhook_keys` (
	`id` varchar(40) NOT NULL,
	`digest` varchar(64) NOT NULL,
	`label` varchar(160) NOT NULL,
	`issuedByMembershipId` varchar(40),
	`issuedAt` timestamp NOT NULL DEFAULT (now()),
	`revokedAt` timestamp,
	`revokedByMembershipId` varchar(40),
	`lastUsedAt` timestamp,
	CONSTRAINT `retention_webhook_keys_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_webhook_keys_digest_unique` UNIQUE(`digest`)
);
--> statement-breakpoint
ALTER TABLE `retention_activity_aggregates` ADD CONSTRAINT `retention_activity_aggregates_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_cases` ADD CONSTRAINT `retention_cases_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_checkin_cycles` ADD CONSTRAINT `retention_checkin_cycles_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_client_source_ids` ADD CONSTRAINT `retention_client_source_ids_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_evidence` ADD CONSTRAINT `retention_evidence_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_evidence` ADD CONSTRAINT `retention_evidence_sourceEventId_retention_source_events_id_fk` FOREIGN KEY (`sourceEventId`) REFERENCES `retention_source_events`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_followup_tasks` ADD CONSTRAINT `retention_followup_tasks_caseId_retention_cases_id_fk` FOREIGN KEY (`caseId`) REFERENCES `retention_cases`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_interventions` ADD CONSTRAINT `retention_interventions_caseId_retention_cases_id_fk` FOREIGN KEY (`caseId`) REFERENCES `retention_cases`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_interventions` ADD CONSTRAINT `retention_interventions_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_memberships` ADD CONSTRAINT `retention_memberships_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_outcomes` ADD CONSTRAINT `retention_outcomes_caseId_retention_cases_id_fk` FOREIGN KEY (`caseId`) REFERENCES `retention_cases`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_outcomes` ADD CONSTRAINT `retention_outcomes_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_source_events` ADD CONSTRAINT `retention_source_events_clientId_retention_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_source_events` ADD CONSTRAINT `retention_source_events_cycleId_retention_checkin_cycles_id_fk` FOREIGN KEY (`cycleId`) REFERENCES `retention_checkin_cycles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_webhook_keys` ADD CONSTRAINT `retention_webhook_issued_fk` FOREIGN KEY (`issuedByMembershipId`) REFERENCES `retention_memberships`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_webhook_keys` ADD CONSTRAINT `retention_webhook_revoked_fk` FOREIGN KEY (`revokedByMembershipId`) REFERENCES `retention_memberships`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `retention_activity_aggregates_client_observed_idx` ON `retention_activity_aggregates` (`clientId`,`observedAt`);--> statement-breakpoint
CREATE INDEX `retention_cases_coach_risk_idx` ON `retention_cases` (`coachId`,`riskLevel`);--> statement-breakpoint
CREATE INDEX `retention_cases_followup_idx` ON `retention_cases` (`followUpDue`);--> statement-breakpoint
CREATE INDEX `retention_checkin_cycles_client_due_idx` ON `retention_checkin_cycles` (`clientId`,`dueAt`);--> statement-breakpoint
CREATE INDEX `retention_client_source_ids_client_idx` ON `retention_client_source_ids` (`clientId`);--> statement-breakpoint
CREATE INDEX `retention_clients_coach_idx` ON `retention_clients` (`coachId`);--> statement-breakpoint
CREATE INDEX `retention_evidence_case_at_idx` ON `retention_evidence` (`caseId`,`at`);--> statement-breakpoint
CREATE INDEX `retention_evidence_client_at_idx` ON `retention_evidence` (`clientId`,`at`);--> statement-breakpoint
CREATE INDEX `retention_followup_tasks_state_due_idx` ON `retention_followup_tasks` (`state`,`dueAt`);--> statement-breakpoint
CREATE INDEX `retention_interventions_case_at_idx` ON `retention_interventions` (`caseId`,`at`);--> statement-breakpoint
CREATE INDEX `retention_outcomes_case_kind_idx` ON `retention_outcomes` (`caseId`,`kind`);--> statement-breakpoint
CREATE INDEX `retention_source_events_client_idx` ON `retention_source_events` (`clientId`);--> statement-breakpoint
CREATE INDEX `retention_sync_runs_source_started_idx` ON `retention_sync_runs` (`source`,`startedAt`);--> statement-breakpoint
CREATE INDEX `retention_webhook_keys_active_idx` ON `retention_webhook_keys` (`revokedAt`);
