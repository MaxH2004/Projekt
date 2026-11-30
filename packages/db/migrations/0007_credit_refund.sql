-- Paying credit back to a tenant. An outgoing transaction assigned to a
-- tenancy is a refund; it uses up the credit of earlier payments, oldest
-- first. See docs/adr/0003-rent-charges-and-payments.md, section 4.

-- How much of a payment's credit a refund used. Negative rows give it back
-- when the refund is undone. Insert-only.
CREATE TABLE credit_refund (
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES organization (id),
  refund_assignment_id  uuid NOT NULL,
  payment_assignment_id uuid NOT NULL,
  amount_cents          bigint NOT NULL CHECK (amount_cents <> 0),
  created_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, refund_assignment_id) REFERENCES transaction_assignment (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_assignment_id) REFERENCES transaction_assignment (tenant_id, id),
  CHECK (refund_assignment_id <> payment_assignment_id)
);
CREATE INDEX credit_refund_refund_idx ON credit_refund (refund_assignment_id);
CREATE INDEX credit_refund_payment_idx ON credit_refund (payment_assignment_id);

CREATE TRIGGER credit_refund_immutable BEFORE UPDATE OR DELETE ON credit_refund
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
CREATE TRIGGER credit_refund_no_truncate BEFORE TRUNCATE ON credit_refund
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();

ALTER TABLE credit_refund ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_refund FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credit_refund
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT ON credit_refund TO hv_app;

-- Replaces the version of 0006: assignments to a tenancy may now be outgoing
-- (refunds), and refunds count against the credit of payments.
--
-- For an assignment:
-- - a payment (incoming, to a tenancy): allocated and refunded are each at
--   least zero and together at most the amount; once undone, both are zero;
-- - a refund (outgoing, to a tenancy): allocates nothing and uses exactly its
--   amount of credit while active, nothing once undone, only from payments of
--   the same tenancy;
-- - a posting to an account: allocates and refunds nothing.
CREATE OR REPLACE FUNCTION finance_check_totals(p_tenancy uuid, p_month date, p_kind text, p_assignment uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  owed bigint;
  paid bigint;
  allocated bigint;
  refunded_from bigint;
  refunded_by bigint;
  tx_amount bigint;
  expected_refund bigint;
  assignment transaction_assignment%ROWTYPE;
BEGIN
  IF p_tenancy IS NOT NULL THEN
    SELECT coalesce(sum(amount_cents), 0) INTO owed FROM rent_charge WHERE tenancy_id = p_tenancy AND month = p_month AND kind = p_kind;
    SELECT coalesce(sum(amount_cents), 0) INTO paid FROM payment_allocation WHERE tenancy_id = p_tenancy AND month = p_month AND kind = p_kind;
    IF owed < 0 THEN
      RAISE EXCEPTION 'rent of tenancy % for % % is below zero', p_tenancy, p_month, p_kind USING ERRCODE = 'check_violation';
    END IF;
    IF paid < 0 OR paid > owed THEN
      RAISE EXCEPTION 'rent of tenancy % for % % is paid % of %', p_tenancy, p_month, p_kind, paid, owed USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF p_assignment IS NOT NULL THEN
    SELECT * INTO assignment FROM transaction_assignment WHERE id = p_assignment;
    SELECT amount_cents INTO tx_amount FROM bank_transaction WHERE id = assignment.bank_transaction_id;
    SELECT coalesce(sum(amount_cents), 0) INTO allocated FROM payment_allocation WHERE assignment_id = p_assignment;
    SELECT coalesce(sum(amount_cents), 0) INTO refunded_from FROM credit_refund WHERE payment_assignment_id = p_assignment;
    SELECT coalesce(sum(amount_cents), 0) INTO refunded_by FROM credit_refund WHERE refund_assignment_id = p_assignment;

    IF assignment.tenancy_id IS NOT NULL AND tx_amount > 0 THEN
      IF allocated < 0 OR refunded_from < 0 OR allocated + refunded_from > tx_amount
         OR refunded_by <> 0
         OR (assignment.reversed_at IS NOT NULL AND (allocated <> 0 OR refunded_from <> 0)) THEN
        RAISE EXCEPTION 'payment % allocates % and refunds % of %', p_assignment, allocated, refunded_from, tx_amount
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF assignment.tenancy_id IS NOT NULL THEN
      -- PL/pgSQL ends an IF condition at the first THEN, so no CASE inside it.
      expected_refund := CASE WHEN assignment.reversed_at IS NULL THEN -tx_amount ELSE 0 END;
      IF allocated <> 0 OR refunded_from <> 0
         OR refunded_by <> expected_refund THEN
        RAISE EXCEPTION 'refund % uses % of credit for %', p_assignment, refunded_by, -tx_amount USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
        SELECT FROM credit_refund r JOIN transaction_assignment p ON p.id = r.payment_assignment_id
        WHERE r.refund_assignment_id = p_assignment AND p.tenancy_id IS DISTINCT FROM assignment.tenancy_id
      ) THEN
        RAISE EXCEPTION 'refund % uses credit of another tenancy', p_assignment USING ERRCODE = 'check_violation';
      END IF;
    ELSIF allocated <> 0 OR refunded_from <> 0 OR refunded_by <> 0 THEN
      RAISE EXCEPTION 'posting % cannot allocate or refund', p_assignment USING ERRCODE = 'check_violation';
    END IF;

    IF EXISTS (SELECT FROM payment_allocation WHERE assignment_id = p_assignment AND tenancy_id IS DISTINCT FROM assignment.tenancy_id) THEN
      RAISE EXCEPTION 'assignment % allocates to another tenancy', p_assignment USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END $$;

-- Replaces the version of 0006, which allowed only incoming transactions on a tenancy.
CREATE OR REPLACE FUNCTION transaction_assignment_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM finance_check_totals(NULL, NULL, NULL, NEW.id);
  RETURN NULL;
END $$;

CREATE FUNCTION credit_refund_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM finance_check_totals(NULL, NULL, NULL, NEW.refund_assignment_id);
  PERFORM finance_check_totals(NULL, NULL, NULL, NEW.payment_assignment_id);
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER credit_refund_totals AFTER INSERT ON credit_refund
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION credit_refund_check();
