-- Hand-written (implementation review D11, constitution V). History rows are never deleted, and a
-- cleared endorsement or decision never counts again. No code path deletes or un-clears today; these
-- triggers make that hold no matter which code writes.

-- FR-024: a negotiation is the anchor of its versions, messages, decisions and audit trail; it is
-- never deleted, in any state.
CREATE TRIGGER `negotiations_no_delete`
BEFORE DELETE ON `negotiations`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'negotiations: rows are never deleted');
END;
--> statement-breakpoint
-- FR-018: proposal versions are immutable history.
CREATE TRIGGER `proposal_versions_no_delete`
BEFORE DELETE ON `proposal_versions`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'proposal_versions: rows are never deleted');
END;
--> statement-breakpoint
-- Endorsements and decisions are cleared through `cleared_at`, never deleted.
CREATE TRIGGER `endorsements_no_delete`
BEFORE DELETE ON `endorsements`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'endorsements: rows are cleared, never deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `decisions_no_delete`
BEFORE DELETE ON `decisions`
FOR EACH ROW
BEGIN
	SELECT RAISE(ABORT, 'decisions: rows are cleared, never deleted');
END;
--> statement-breakpoint
-- A cleared endorsement or decision stays cleared: `cleared_at` never goes back to NULL (and never
-- moves once set), so an expired or rejected version's approval cannot count again.
CREATE TRIGGER `endorsements_cleared_final`
BEFORE UPDATE ON `endorsements`
FOR EACH ROW
WHEN OLD.`cleared_at` IS NOT NULL AND NEW.`cleared_at` IS NOT OLD.`cleared_at`
BEGIN
	SELECT RAISE(ABORT, 'endorsements: a cleared row stays cleared');
END;
--> statement-breakpoint
CREATE TRIGGER `decisions_cleared_final`
BEFORE UPDATE ON `decisions`
FOR EACH ROW
WHEN OLD.`cleared_at` IS NOT NULL AND NEW.`cleared_at` IS NOT OLD.`cleared_at`
BEGIN
	SELECT RAISE(ABORT, 'decisions: a cleared row stays cleared');
END;
