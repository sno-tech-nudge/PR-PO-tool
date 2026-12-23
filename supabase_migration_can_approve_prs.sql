-- Roles Super FL, Observer and PR Approver are retired.
--
--  * PR Approver is no longer a role. It becomes a switch on Finance Team members, like can_approve_vendors and
--    can_approve_pos: can_approve_prs. Everyone who held the PR Approver role becomes Finance Team with the switch on.
--    The second purchase request level keeps its stored name, required_role = 'pr_approver', so every existing
--    approval row, rule and API caller keeps working; the app now reads that name as "Finance Team member with
--    can_approve_prs". Requests waiting at that level are therefore picked up by the people ticked here.
--  * Super FL (could act on any Functional Leader level) becomes Functional Leader.
--  * Observer (read-only) becomes Employee.
--
-- Run it once, in this order, BEFORE the app that reads can_approve_prs is deployed. The column is added first and
-- is additive, so the old app keeps working in between.

ALTER TABLE team_members ADD COLUMN IF NOT EXISTS can_approve_prs boolean NOT NULL DEFAULT false;

-- The team log also records PR approval being given or taken away (the log was updated before the people moved,
-- so each role change below is logged under the person's name).
CREATE OR REPLACE FUNCTION public.log_team_member_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  by_email text;
  by_name  text;
  src      text;
  act      text;
  det      text;
  tgt      text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.changed_by IS NOT NULL AND OLD.changed_at > now() - interval '15 seconds' THEN by_email := OLD.changed_by; END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.changed_by IS NOT NULL AND NEW.changed_at > now() - interval '60 seconds' THEN by_email := NEW.changed_by; END IF;
  ELSE
    IF NEW.changed_by IS NOT NULL AND NEW.changed_at IS DISTINCT FROM OLD.changed_at AND NEW.changed_at > now() - interval '60 seconds' THEN by_email := NEW.changed_by; END IF;
  END IF;
  IF by_email IS NOT NULL THEN
    SELECT name INTO by_name FROM team_members WHERE lower(email) = lower(by_email) LIMIT 1;
    src := 'app';
  ELSE
    by_email := 'direct database change';
    src := 'database';
  END IF;

  IF TG_OP = 'INSERT' THEN
    act := 'member_added'; tgt := NEW.email;
    det := concat(NEW.name, ' added as ', NEW.role);
  ELSIF TG_OP = 'DELETE' THEN
    act := 'member_removed'; tgt := OLD.email;
    det := concat(OLD.name, ' removed (was ', OLD.role, ')');
  ELSE
    tgt := NEW.email;
    det := concat_ws('; ',
      CASE WHEN NEW.role IS DISTINCT FROM OLD.role THEN concat('role ', OLD.role, ' to ', NEW.role) END,
      CASE WHEN NEW.can_approve_vendors IS DISTINCT FROM OLD.can_approve_vendors THEN concat('vendor approval ', CASE WHEN NEW.can_approve_vendors THEN 'given' ELSE 'taken away' END) END,
      CASE WHEN NEW.can_approve_pos IS DISTINCT FROM OLD.can_approve_pos THEN concat('PO approval ', CASE WHEN NEW.can_approve_pos THEN 'given' ELSE 'taken away' END) END,
      CASE WHEN NEW.can_approve_prs IS DISTINCT FROM OLD.can_approve_prs THEN concat('PR approval ', CASE WHEN NEW.can_approve_prs THEN 'given' ELSE 'taken away' END) END,
      CASE WHEN NEW.function IS DISTINCT FROM OLD.function THEN concat('function ', coalesce(OLD.function, 'none'), ' to ', coalesce(NEW.function, 'none')) END,
      CASE WHEN NEW.name IS DISTINCT FROM OLD.name THEN concat('name ', OLD.name, ' to ', NEW.name) END,
      CASE WHEN NEW.email IS DISTINCT FROM OLD.email THEN concat('email ', OLD.email, ' to ', NEW.email) END
    );
    IF det = '' THEN RETURN NEW; END IF;      -- nothing worth recording (e.g. only the stamp changed)
    act := CASE WHEN NEW.role IS DISTINCT FROM OLD.role THEN 'role_changed' ELSE 'member_updated' END;
  END IF;

  INSERT INTO system_logs (category, action, target, detail, actor_email, actor_name, source)
  VALUES ('team', act, tgt, det, by_email, by_name, src);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- recording must never stop the change itself
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $function$;

UPDATE team_members SET role = 'finance', can_approve_vendors = false, can_approve_pos = false, can_approve_prs = true WHERE role = 'pr_approver';
UPDATE team_members SET role = 'fl' WHERE role = 'super_fl';
UPDATE team_members SET role = 'employee' WHERE role = 'observer';

-- Out-of-office hand-offs made under a retired role follow the person to their new one.
UPDATE approval_delegations SET delegator_role = 'finance' WHERE delegator_role = 'pr_approver';
UPDATE approval_delegations SET delegator_role = 'fl' WHERE delegator_role = 'super_fl';
