-- Extend the append-only audit log to cover master data, meters, bank accounts
-- and payment reminders in addition to financial tables.

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'owner', 'property', 'building', 'unit', 'unit_area',
    'person', 'tenancy_party', 'meter', 'meter_reading',
    'bank_account', 'payment_reminder'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_record()',
      t || '_audit',
      t
    );
  END LOOP;
END $$;
