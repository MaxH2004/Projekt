-- Configurable automatic monthly rent charge generation per organization.

ALTER TABLE organization ADD COLUMN auto_generate_charges boolean NOT NULL DEFAULT true;

GRANT UPDATE (auto_generate_charges) ON organization TO hv_app;
