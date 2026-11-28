CREATE TABLE `retention_trainerize_message_keys` (
	`id` varchar(40) NOT NULL,
	`groupId` varchar(191) NOT NULL,
	`activeGroupId` varchar(191),
	`digest` varchar(64) NOT NULL,
	`issuedByMembershipId` varchar(40),
	`issuedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`revokedAt` timestamp(3),
	`revokedByMembershipId` varchar(40),
	`lastAuthenticatedAt` timestamp(3),
	CONSTRAINT `retention_trainerize_message_keys_id` PRIMARY KEY(`id`),
	CONSTRAINT `tr_message_key_digest_unique` UNIQUE(`digest`),
	CONSTRAINT `tr_message_key_active_group_unique` UNIQUE(`activeGroupId`)
);
--> statement-breakpoint
CREATE TABLE `retention_trainerize_message_receipts` (
	`id` varchar(40) NOT NULL,
	`groupId` varchar(191) NOT NULL,
	`messageId` varchar(20) NOT NULL,
	`threadId` varchar(20) NOT NULL,
	`senderId` varchar(20) NOT NULL,
	`recipientId` varchar(20) NOT NULL,
	`keyId` varchar(40) NOT NULL,
	`receivedAt` timestamp(3) NOT NULL,
	`status` enum('queued','processing','retry','processed','ignored','needs_review','failed') NOT NULL DEFAULT 'queued',
	`attemptCount` int NOT NULL DEFAULT 0,
	`nextAttemptAt` timestamp(3) NOT NULL,
	`leaseToken` varchar(40),
	`leaseExpiresAt` timestamp(3),
	`processedAt` timestamp(3),
	CONSTRAINT `retention_trainerize_message_receipts_id` PRIMARY KEY(`id`),
	CONSTRAINT `tr_message_receipt_group_message_unique` UNIQUE(`groupId`,`messageId`)
);
--> statement-breakpoint
CREATE TABLE `retention_trainerize_message_texts` (
	`receiptId` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`messageAt` timestamp(3),
	`text` text NOT NULL,
	CONSTRAINT `retention_trainerize_message_texts_receiptId` PRIMARY KEY(`receiptId`)
);
--> statement-breakpoint
ALTER TABLE `retention_trainerize_message_keys` ADD CONSTRAINT `tr_msg_key_issuer_fk` FOREIGN KEY (`issuedByMembershipId`) REFERENCES `retention_memberships`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_trainerize_message_keys` ADD CONSTRAINT `tr_msg_key_revoker_fk` FOREIGN KEY (`revokedByMembershipId`) REFERENCES `retention_memberships`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_trainerize_message_receipts` ADD CONSTRAINT `tr_msg_receipt_key_fk` FOREIGN KEY (`keyId`) REFERENCES `retention_trainerize_message_keys`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_trainerize_message_texts` ADD CONSTRAINT `tr_msg_text_receipt_fk` FOREIGN KEY (`receiptId`) REFERENCES `retention_trainerize_message_receipts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_trainerize_message_texts` ADD CONSTRAINT `tr_msg_text_client_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `tr_message_key_group_idx` ON `retention_trainerize_message_keys` (`groupId`);--> statement-breakpoint
CREATE INDEX `tr_message_receipt_due_idx` ON `retention_trainerize_message_receipts` (`status`,`nextAttemptAt`);--> statement-breakpoint
CREATE INDEX `tr_message_receipt_received_idx` ON `retention_trainerize_message_receipts` (`receivedAt`,`id`);--> statement-breakpoint
CREATE INDEX `tr_message_receipt_key_idx` ON `retention_trainerize_message_receipts` (`keyId`);--> statement-breakpoint
CREATE INDEX `tr_message_text_client_idx` ON `retention_trainerize_message_texts` (`clientId`);