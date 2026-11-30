-- Rent is due on the third working day of its period (§ 556b (1) BGB), with
-- the holidays of the building's federal state; see
-- docs/domain-rules/rent-due-date.md. Due dates of existing charges are
-- recalculated by the application (refreshDueDates), which needs to update them.
GRANT UPDATE (due_date) ON rent_charge TO hv_app;
