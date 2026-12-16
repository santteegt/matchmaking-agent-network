-- Analysis D12, owner decision 2026-11-10: a rejected version is dead (T13). `proposal_versions`
-- gains the status `rejected`, and the status trigger allows `current -> rejected`.
--
-- Hand-edited from the drizzle-kit output. SQLite cannot change a CHECK constraint in place, so the
-- table is rebuilt. drizzle's migrator runs every pending migration inside one transaction, where
-- `PRAGMA foreign_keys=OFF` is a no-op; instead the foreign keys that point at this table
-- (endorsements, decisions, deals) are deferred to the commit. The rows are copied aside, the table
-- is dropped (its indexes and triggers go with it; the implicit delete fires no trigger), re-created
-- under the same name with the same columns, and the rows are put back with their ids, which
-- resolves every deferred violation before the commit. The indexes and the triggers of
-- 0000_init.sql and 0001_history_guards.sql are re-created below.
PRAGMA defer_foreign_keys = ON;
--> statement-breakpoint
CREATE TABLE `__proposal_versions_copy` AS SELECT * FROM `proposal_versions`;
--> statement-breakpoint
DROP TABLE `proposal_versions`;
--> statement-breakpoint
CREATE TABLE `proposal_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`negotiation_id` text NOT NULL,
	`version_no` integer NOT NULL,
	`author_member_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`price_amount` text NOT NULL,
	`currency` text NOT NULL,
	`quantity` integer,
	`scope` text,
	`delivery` text NOT NULL,
	`conditions` text NOT NULL,
	`expires_at` integer NOT NULL,
	`terms_canonical` text NOT NULL,
	`terms_hash` text NOT NULL,
	`status` text NOT NULL,
	`supersedes_version_no` integer,
	`created_at` integer NOT NULL,
	`status_changed_at` integer,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`negotiation_id`) REFERENCES `negotiations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "proposal_versions_status_chk" CHECK("proposal_versions"."status" IN ('current', 'superseded', 'expired', 'rejected')),
	CONSTRAINT "proposal_versions_version_no_chk" CHECK("proposal_versions"."version_no" >= 1),
	CONSTRAINT "proposal_versions_quantity_chk" CHECK("proposal_versions"."quantity" IS NULL OR "proposal_versions"."quantity" >= 1)
);
--> statement-breakpoint
INSERT INTO `proposal_versions`("id", "community_id", "negotiation_id", "version_no", "author_member_id", "credential_id", "price_amount", "currency", "quantity", "scope", "delivery", "conditions", "expires_at", "terms_canonical", "terms_hash", "status", "supersedes_version_no", "created_at", "status_changed_at") SELECT "id", "community_id", "negotiation_id", "version_no", "author_member_id", "credential_id", "price_amount", "currency", "quantity", "scope", "delivery", "conditions", "expires_at", "terms_canonical", "terms_hash", "status", "supersedes_version_no", "created_at", "status_changed_at" FROM `__proposal_versions_copy`;
--> statement-breakpoint
DROP TABLE `__proposal_versions_copy`;
--> statement-breakpoint
CREATE UNIQUE INDEX `proposal_versions_negotiation_version_uq` ON `proposal_versions` (`negotiation_id`,`version_no`);
--> statement-breakpoint
CREATE UNIQUE INDEX `proposal_versions_one_current_uq` ON `proposal_versions` (`negotiation_id`) WHERE "proposal_versions"."status" = 'current';
--> statement-breakpoint
-- FR-018: a proposal version never changes except for `status` and `status_changed_at` (as in 0000_init.sql).
CREATE TRIGGER `proposal_versions_immutable_terms`
BEFORE UPDATE ON `proposal_versions`
FOR EACH ROW
WHEN NEW.`id` IS NOT OLD.`id`
	OR NEW.`community_id` IS NOT OLD.`community_id`
	OR NEW.`negotiation_id` IS NOT OLD.`negotiation_id`
	OR NEW.`version_no` IS NOT OLD.`version_no`
	OR NEW.`author_member_id` IS NOT OLD.`author_member_id`
	OR NEW.`credential_id` IS NOT OLD.`credential_id`
	OR NEW.`price_amount` IS NOT OLD.`price_amount`
	OR NEW.`currency` IS NOT OLD.`currency`
	OR NEW.`quantity` IS NOT OLD.`quantity`
	OR NEW.`scope` IS NOT OLD.`scope`
	OR NEW.`delivery` IS NOT OLD.`delivery`
	OR NEW.`conditions` IS NOT OLD.`conditions`
	OR NEW.`expires_at` IS NOT OLD.`expires_at`
	OR NEW.`terms_canonical` IS NOT OLD.`terms_canonical`
	OR NEW.`terms_hash` IS NOT OLD.`terms_hash`
	OR NEW.`supersedes_version_no` IS NOT OLD.`supersedes_version_no`
	OR NEW.`created_at` IS NOT OLD.`created_at`
BEGIN
	SELECT RAISE(ABORT, 'proposal_versions: only status and status_changed_at may change');
END;
--> statement-breakpoint
-- FR-018, D12: the only status moves are current -> superseded, current -> expired and
-- current -> rejected; a version that is no longer current keeps its status and status_changed_at.
CREATE TRIGGER `proposal_versions_status_transition`
BEFORE UPDATE ON `proposal_versions`
FOR EACH ROW
WHEN (NEW.`status` IS NOT OLD.`status` OR NEW.`status_changed_at` IS NOT OLD.`status_changed_at`)
	AND NOT (OLD.`status` = 'current' AND NEW.`status` IN ('superseded', 'expired', 'rejected'))
BEGIN
	SELECT RAISE(ABORT, 'proposal_versions: status may only move from current to superseded, expired or rejected');
END;
--> statement-breakpoint
-- FR-018: proposal versions are immutable history (as in 0001_history_guards.sql).
CREATE TRIGGER `proposal_versions_no_delete`
BEFORE DELETE ON `proposal_versions`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'proposal_versions: rows are never deleted');
END;
