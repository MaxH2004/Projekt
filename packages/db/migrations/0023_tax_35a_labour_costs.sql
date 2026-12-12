-- Optional labour cost shares under § 35a (2) (household services) and
-- § 35a (3) (craftsman services) EStG per expense line (review-tax-adviser.md T7).

ALTER TABLE expense_line
  ADD COLUMN section35a_household_cents bigint NOT NULL DEFAULT 0 CHECK (section35a_household_cents >= 0),
  ADD COLUMN section35a_craftsman_cents bigint NOT NULL DEFAULT 0 CHECK (section35a_craftsman_cents >= 0),
  ADD CONSTRAINT expense_line_section35a_within_amount
    CHECK (section35a_household_cents + section35a_craftsman_cents <= amount_cents);
