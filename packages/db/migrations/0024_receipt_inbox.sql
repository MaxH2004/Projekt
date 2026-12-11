-- Receipt inbox: allow receipts to be uploaded before an expense exists and
-- attached once to an expense later. Once attached, a receipt stays immutable
-- and cannot be reassigned or deleted.

ALTER TABLE document DROP CONSTRAINT document_check;
ALTER TABLE document ADD CONSTRAINT document_link_check
  CHECK (num_nonnulls(property_id, tenancy_id, expense_id) >= 1 OR kind = 'receipt');

CREATE INDEX document_inbox_idx ON document (tenant_id, uploaded_at DESC)
  WHERE kind = 'receipt' AND expense_id IS NULL AND property_id IS NULL AND tenancy_id IS NULL;

CREATE FUNCTION document_check_attach() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind <> 'receipt' OR OLD.expense_id IS NOT NULL OR OLD.property_id IS NOT NULL OR OLD.tenancy_id IS NOT NULL THEN
    RAISE EXCEPTION 'document % cannot be attached to an expense', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.expense_id IS NULL THEN
    RAISE EXCEPTION 'document % requires an expense_id when attaching', OLD.id USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER document_attach
  BEFORE UPDATE OF expense_id ON document
  FOR EACH ROW EXECUTE FUNCTION document_check_attach();

GRANT UPDATE (expense_id) ON document TO hv_app;
