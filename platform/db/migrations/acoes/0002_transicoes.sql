-- acoes/0002: Only valid state transitions of proposals and approvals, also in the database (DAT-42, independent review).
-- The code already respects the state machine, but the database now refuses the rest: a revoked or expired approval never returns to `approved`, a rejected proposal,
-- expired or invalidated never reopen, and proposed and approved are born in the initial state (`preview`; `approved` or `rejected`) and in review 1. Each state change goes up the review in one, and without changing the state the revision does not change (it does not reduce or go up the review alone).
--   Proposal transitions from preview to approved, rejected, expired or invalidated. Approved may expire or become
--   invalid. Other states are terminal. Approval transitions from approved to revoked or
-- Status and review go together; the other columns that the application can change are already limited by the privileges of 0001. This migration runs like migrating role.

SET LOCAL ROLE acoes_owner;

CREATE FUNCTION acoes.check_proposal_state() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'preview' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'proposta nasce em preview, na revisão 1' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT ((OLD.state = 'preview' AND NEW.state IN ('approved', 'rejected', 'expired', 'invalidated'))
         OR (OLD.state = 'approved' AND NEW.state IN ('expired', 'invalidated')))
       OR NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'transição de estado da proposta inválida' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.revision <> OLD.revision THEN
    RAISE EXCEPTION 'a revisão da proposta só muda junto com o estado' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION acoes.check_approval_state() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state NOT IN ('approved', 'rejected') OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'aprovação nasce aprovada ou rejeitada, na revisão 1' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT (OLD.state = 'approved' AND NEW.state IN ('revoked', 'expired'))
       OR NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'transição de estado da aprovação inválida' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.revision <> OLD.revision THEN
    RAISE EXCEPTION 'a revisão da aprovação só muda junto com o estado' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION acoes.check_proposal_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION acoes.check_approval_state() FROM PUBLIC;

CREATE TRIGGER proposals_state BEFORE INSERT OR UPDATE ON acoes.proposals FOR EACH ROW EXECUTE FUNCTION acoes.check_proposal_state();
CREATE TRIGGER approvals_state BEFORE INSERT OR UPDATE ON acoes.approvals FOR EACH ROW EXECUTE FUNCTION acoes.check_approval_state();

RESET ROLE;
