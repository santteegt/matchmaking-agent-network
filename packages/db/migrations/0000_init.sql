CREATE TABLE `communities` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`member_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text,
	`token_hash` text NOT NULL,
	`token_prefix` text NOT NULL,
	`scopes` text NOT NULL,
	`expires_at` integer,
	`revoked_at` integer,
	`disabled_at` integer,
	`disabled_by_member_id` text,
	`disabled_reason` text,
	`last_checkin_at` integer,
	`previous_checkin_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`disabled_by_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "credentials_kind_chk" CHECK("credentials"."kind" IN ('agent', 'web_session')),
	CONSTRAINT "credentials_scopes_json_chk" CHECK(json_valid("credentials"."scopes"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credentials_token_hash_unique` ON `credentials` (`token_hash`);--> statement-breakpoint
CREATE INDEX `credentials_member_idx` ON `credentials` (`member_id`);--> statement-breakpoint
CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`code_prefix` text NOT NULL,
	`discord_handle` text NOT NULL,
	`expires_at` integer NOT NULL,
	`max_credentials` integer NOT NULL,
	`created_by_member_id` text NOT NULL,
	`redeemed_at` integer,
	`redeemed_by_member_id` text,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`redeemed_by_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invites_code_hash_unique` ON `invites` (`code_hash`);--> statement-breakpoint
CREATE INDEX `invites_community_idx` ON `invites` (`community_id`);--> statement-breakpoint
CREATE TABLE `listings` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`owner_member_id` text NOT NULL,
	`side` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`tags` text NOT NULL,
	`price_amount` text,
	`currency` text,
	`price_note` text,
	`availability_remaining` integer,
	`status` text NOT NULL,
	`link_url` text,
	`on_behalf_of` text,
	`created_by_credential_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "listings_side_chk" CHECK("listings"."side" IN ('offer', 'want')),
	CONSTRAINT "listings_kind_chk" CHECK("listings"."kind" IN ('product', 'service')),
	CONSTRAINT "listings_status_chk" CHECK("listings"."status" IN ('active', 'paused', 'sold_out', 'withdrawn')),
	CONSTRAINT "listings_tags_json_chk" CHECK(json_valid("listings"."tags")),
	CONSTRAINT "listings_currency_required_chk" CHECK("listings"."price_amount" IS NULL OR "listings"."currency" IS NOT NULL),
	CONSTRAINT "listings_availability_chk" CHECK("listings"."availability_remaining" IS NULL OR "listings"."availability_remaining" >= 0),
	CONSTRAINT "listings_link_url_https_chk" CHECK("listings"."link_url" IS NULL OR "listings"."link_url" LIKE 'https:%')
);
--> statement-breakpoint
CREATE INDEX `listings_community_status_side_kind_idx` ON `listings` (`community_id`,`status`,`side`,`kind`);--> statement-breakpoint
CREATE INDEX `listings_owner_idx` ON `listings` (`owner_member_id`);--> statement-breakpoint
CREATE INDEX `listings_community_created_idx` ON `listings` (`community_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`handle` text,
	`status` text NOT NULL,
	`role` text NOT NULL,
	`admission_source` text NOT NULL,
	`portal_issuer` text,
	`portal_subject` text,
	`portal_user_id` text,
	`portal_profile_id` text,
	`portal_display_name` text,
	`portal_handle` text,
	`discord_handle` text,
	`email` text,
	`email_verified_at` integer,
	`contact_after_deal` text,
	`max_credentials` integer NOT NULL,
	`inbox_seq` integer DEFAULT 0 NOT NULL,
	`invite_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`invite_id`) REFERENCES `invites`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "members_status_chk" CHECK("members"."status" IN ('pending_handle', 'active')),
	CONSTRAINT "members_role_chk" CHECK("members"."role" IN ('member', 'admin')),
	CONSTRAINT "members_admission_source_chk" CHECK("members"."admission_source" IN ('portal', 'invite')),
	CONSTRAINT "members_handle_null_only_pending_chk" CHECK("members"."handle" IS NOT NULL OR "members"."status" = 'pending_handle'),
	CONSTRAINT "members_contact_after_deal_len_chk" CHECK("members"."contact_after_deal" IS NULL OR length("members"."contact_after_deal") <= 200),
	CONSTRAINT "members_max_credentials_chk" CHECK("members"."max_credentials" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_community_handle_uq` ON `members` (`community_id`,`handle`) WHERE "members"."handle" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `members_community_portal_uq` ON `members` (`community_id`,`portal_issuer`,`portal_subject`) WHERE "members"."portal_subject" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `members_community_email_uq` ON `members` (`community_id`,lower("email")) WHERE "members"."email" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `private_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`member_id` text NOT NULL,
	`hard_limits` text NOT NULL,
	`soft_preferences` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "private_policies_hard_limits_json_chk" CHECK(json_valid("private_policies"."hard_limits"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `private_policies_listing_member_uq` ON `private_policies` (`listing_id`,`member_id`);--> statement-breakpoint
CREATE TABLE `audit_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`at` integer NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_member_id` text,
	`actor_credential_id` text,
	`action` text NOT NULL,
	`subject_kind` text NOT NULL,
	`subject_id` text NOT NULL,
	`negotiation_id` text,
	`visibility` text NOT NULL,
	`detail` text NOT NULL,
	`untrusted` text,
	`request_id` text,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`negotiation_id`) REFERENCES `negotiations`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "audit_entries_actor_kind_chk" CHECK("audit_entries"."actor_kind" IN ('agent', 'web', 'admin', 'system')),
	CONSTRAINT "audit_entries_visibility_chk" CHECK("audit_entries"."visibility" IN ('participants', 'owner', 'admin')),
	CONSTRAINT "audit_entries_detail_json_chk" CHECK(json_valid("audit_entries"."detail")),
	CONSTRAINT "audit_entries_untrusted_json_chk" CHECK(json_valid("audit_entries"."untrusted"))
);
--> statement-breakpoint
CREATE INDEX `audit_entries_negotiation_at_idx` ON `audit_entries` (`negotiation_id`,`at`);--> statement-breakpoint
CREATE INDEX `audit_entries_community_at_idx` ON `audit_entries` (`community_id`,`at`);--> statement-breakpoint
CREATE TABLE `deals` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`negotiation_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`version_id` text NOT NULL,
	`version_no` integer NOT NULL,
	`seller_member_id` text NOT NULL,
	`buyer_member_id` text NOT NULL,
	`seller_handle` text NOT NULL,
	`buyer_handle` text NOT NULL,
	`price_amount` text NOT NULL,
	`currency` text NOT NULL,
	`quantity` integer,
	`terms_canonical` text NOT NULL,
	`terms_hash` text NOT NULL,
	`link_url` text,
	`seller_decided_at` integer NOT NULL,
	`buyer_decided_at` integer NOT NULL,
	`approved_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`negotiation_id`) REFERENCES `negotiations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version_id`) REFERENCES `proposal_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`seller_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`buyer_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deals_negotiation_id_unique` ON `deals` (`negotiation_id`);--> statement-breakpoint
CREATE INDEX `deals_seller_idx` ON `deals` (`seller_member_id`);--> statement-breakpoint
CREATE INDEX `deals_buyer_idx` ON `deals` (`buyer_member_id`);--> statement-breakpoint
CREATE TABLE `decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`negotiation_id` text NOT NULL,
	`version_id` text,
	`version_no` integer,
	`member_id` text NOT NULL,
	`kind` text NOT NULL,
	`answer` text,
	`reason` text,
	`reported_by_credential_id` text NOT NULL,
	`via` text NOT NULL,
	`created_at` integer NOT NULL,
	`cleared_at` integer,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`negotiation_id`) REFERENCES `negotiations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version_id`) REFERENCES `proposal_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reported_by_credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "decisions_kind_chk" CHECK("decisions"."kind" IN ('approve', 'reject', 'guidance_answer')),
	CONSTRAINT "decisions_via_chk" CHECK("decisions"."via" IN ('agent_report', 'web_direct')),
	CONSTRAINT "decisions_version_required_chk" CHECK("decisions"."kind" = 'guidance_answer' OR ("decisions"."version_id" IS NOT NULL AND "decisions"."version_no" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `decisions_version_member_kind_active_uq` ON `decisions` (`version_id`,`member_id`,`kind`) WHERE "decisions"."cleared_at" IS NULL AND "decisions"."kind" IN ('approve', 'reject');--> statement-breakpoint
CREATE INDEX `decisions_negotiation_idx` ON `decisions` (`negotiation_id`);--> statement-breakpoint
CREATE TABLE `endorsements` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`negotiation_id` text NOT NULL,
	`version_id` text NOT NULL,
	`version_no` integer NOT NULL,
	`member_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`cleared_at` integer,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`negotiation_id`) REFERENCES `negotiations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version_id`) REFERENCES `proposal_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `endorsements_version_member_active_uq` ON `endorsements` (`version_id`,`member_id`) WHERE "endorsements"."cleared_at" IS NULL;--> statement-breakpoint
CREATE INDEX `endorsements_negotiation_idx` ON `endorsements` (`negotiation_id`);--> statement-breakpoint
CREATE TABLE `idempotency_records` (
	`community_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`key` text NOT NULL,
	`request_fingerprint` text NOT NULL,
	`response_status` integer NOT NULL,
	`response_body` text NOT NULL,
	`response_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`credential_id`, `key`),
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `inbox_events` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`member_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`negotiation_id` text,
	`listing_id` text,
	`version_no` integer,
	`action` text,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	`first_delivered_at` integer,
	`received_at` integer,
	`owner_notified_at` integer,
	`decided_at` integer,
	`requeue_of` text,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`negotiation_id`) REFERENCES `negotiations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "inbox_events_kind_chk" CHECK("inbox_events"."kind" IN ('negotiation.opened', 'proposal.created', 'message.posted', 'question.asked', 'endorsement.recorded', 'decision.requested', 'decision.recorded', 'guidance.requested', 'guidance.pending', 'guidance.answered', 'deal.approved', 'negotiation.no_deal', 'negotiation.expired', 'version.expired', 'negotiation.paused', 'negotiation.resumed', 'negotiation.closed', 'listing.sold_out')),
	CONSTRAINT "inbox_events_action_chk" CHECK("inbox_events"."action" IN ('your_turn', 'ask_owner_decision', 'ask_owner_guidance')),
	CONSTRAINT "inbox_events_payload_json_chk" CHECK(json_valid("inbox_events"."payload"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `inbox_events_member_seq_uq` ON `inbox_events` (`member_id`,`seq`);--> statement-breakpoint
CREATE INDEX `inbox_events_negotiation_idx` ON `inbox_events` (`negotiation_id`);--> statement-breakpoint
CREATE TABLE `launch_jtis` (
	`community_id` text NOT NULL,
	`issuer` text NOT NULL,
	`jti` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`issuer`, `jti`),
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `magic_link_tokens` (
	`community_id` text NOT NULL,
	`token_hash` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`purpose` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "magic_link_tokens_purpose_chk" CHECK("magic_link_tokens"."purpose" IN ('verify_email', 'sign_in'))
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`negotiation_id` text NOT NULL,
	`author_member_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`kind` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`negotiation_id`) REFERENCES `negotiations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "messages_kind_chk" CHECK("messages"."kind" IN ('message', 'question'))
);
--> statement-breakpoint
CREATE INDEX `messages_negotiation_created_idx` ON `messages` (`negotiation_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `negotiations` (
	`id` text PRIMARY KEY NOT NULL,
	`community_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`owner_member_id` text NOT NULL,
	`counterparty_member_id` text NOT NULL,
	`status` text NOT NULL,
	`previous_status` text,
	`guidance_requested_by` text,
	`guidance_question` text,
	`guidance_requested_at` integer,
	`deadline_at` integer NOT NULL,
	`max_versions` integer NOT NULL,
	`current_version_no` integer DEFAULT 0 NOT NULL,
	`last_turn_at` integer NOT NULL,
	`stalled_flag` integer DEFAULT false NOT NULL,
	`stalled_at` integer,
	`outcome_reason` text,
	`outcome_note` text,
	`ended_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`counterparty_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`guidance_requested_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "negotiations_status_chk" CHECK("negotiations"."status" IN ('open', 'negotiating', 'needs_guidance', 'provisional', 'paused', 'approved', 'no_deal', 'expired', 'closed')),
	CONSTRAINT "negotiations_previous_status_chk" CHECK("negotiations"."previous_status" IN ('open', 'negotiating', 'needs_guidance', 'provisional', 'paused', 'approved', 'no_deal', 'expired', 'closed')),
	CONSTRAINT "negotiations_outcome_reason_chk" CHECK("negotiations"."outcome_reason" IN ('declined', 'deadline', 'version_limit', 'admin_close', 'listing_withdrawn', 'no_longer_available', 'deal')),
	CONSTRAINT "negotiations_parties_differ_chk" CHECK("negotiations"."counterparty_member_id" <> "negotiations"."owner_member_id"),
	CONSTRAINT "negotiations_current_version_chk" CHECK("negotiations"."current_version_no" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `negotiations_one_active_per_counterparty_uq` ON `negotiations` (`listing_id`,`counterparty_member_id`) WHERE "negotiations"."status" NOT IN ('approved', 'no_deal', 'expired', 'closed');--> statement-breakpoint
CREATE INDEX `negotiations_community_status_idx` ON `negotiations` (`community_id`,`status`);--> statement-breakpoint
CREATE INDEX `negotiations_status_deadline_idx` ON `negotiations` (`status`,`deadline_at`);--> statement-breakpoint
CREATE INDEX `negotiations_owner_idx` ON `negotiations` (`owner_member_id`);--> statement-breakpoint
CREATE INDEX `negotiations_counterparty_idx` ON `negotiations` (`counterparty_member_id`);--> statement-breakpoint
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
	CONSTRAINT "proposal_versions_status_chk" CHECK("proposal_versions"."status" IN ('current', 'superseded', 'expired')),
	CONSTRAINT "proposal_versions_version_no_chk" CHECK("proposal_versions"."version_no" >= 1),
	CONSTRAINT "proposal_versions_quantity_chk" CHECK("proposal_versions"."quantity" IS NULL OR "proposal_versions"."quantity" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `proposal_versions_negotiation_version_uq` ON `proposal_versions` (`negotiation_id`,`version_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `proposal_versions_one_current_uq` ON `proposal_versions` (`negotiation_id`) WHERE "proposal_versions"."status" = 'current';--> statement-breakpoint
CREATE TABLE `rate_limit_counters` (
	`community_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`limit_key` text NOT NULL,
	`scope_id` text DEFAULT '' NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`credential_id`, `limit_key`, `scope_id`, `window_start`),
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`credential_id`) REFERENCES `credentials`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "rate_limit_counters_count_chk" CHECK("rate_limit_counters"."count" >= 0)
);

--> statement-breakpoint
-- Hand-written below this line (task T015). drizzle-kit does not model triggers: when a later
-- generated migration recreates one of these tables, re-create its triggers in that migration.

-- FR-024, constitution V: a negotiation in a terminal state is immutable. The check is on the
-- stored (OLD) status, so the update that moves a row INTO a terminal state is still allowed.
CREATE TRIGGER `negotiations_terminal_immutable`
BEFORE UPDATE ON `negotiations`
FOR EACH ROW
WHEN OLD.`status` IN ('approved', 'no_deal', 'expired', 'closed')
BEGIN
	SELECT RAISE(ABORT, 'negotiations: terminal rows are immutable');
END;
--> statement-breakpoint
-- FR-018: a proposal version never changes except for `status` and `status_changed_at`.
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
-- FR-018: the only status moves are current -> superseded and current -> expired; a version that
-- is no longer current keeps its status and status_changed_at.
CREATE TRIGGER `proposal_versions_status_transition`
BEFORE UPDATE ON `proposal_versions`
FOR EACH ROW
WHEN (NEW.`status` IS NOT OLD.`status` OR NEW.`status_changed_at` IS NOT OLD.`status_changed_at`)
	AND NOT (OLD.`status` = 'current' AND NEW.`status` IN ('superseded', 'expired'))
BEGIN
	SELECT RAISE(ABORT, 'proposal_versions: status may only move from current to superseded or expired');
END;
--> statement-breakpoint
-- Constitution V: the audit log is append-only.
CREATE TRIGGER `audit_entries_no_update`
BEFORE UPDATE ON `audit_entries`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'audit_entries is append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `audit_entries_no_delete`
BEFORE DELETE ON `audit_entries`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'audit_entries is append-only');
END;
--> statement-breakpoint
-- Constitution V: a deal is the immutable record of a terminal outcome.
CREATE TRIGGER `deals_no_update`
BEFORE UPDATE ON `deals`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'deals is append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `deals_no_delete`
BEFORE DELETE ON `deals`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'deals is append-only');
END;
