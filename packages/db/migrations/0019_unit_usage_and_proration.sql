-- What a unit is let as, which decides the income account of its base rent,
-- and how a tenancy charges a month it covers only partly.
ALTER TABLE unit ADD COLUMN usage text NOT NULL DEFAULT 'apartment' CHECK (usage IN ('apartment', 'garage', 'other'));
ALTER TABLE tenancy ADD COLUMN proration text NOT NULL DEFAULT 'calendar_days' CHECK (proration IN ('calendar_days', 'thirty_days'));
