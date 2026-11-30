-- Federal state of a building (ISO 3166-2:DE without the "DE-" prefix).
-- Public holidays, and with them due dates counted in working days, depend on it.
ALTER TABLE building ADD COLUMN state text
  CHECK (state IN ('BW', 'BY', 'BE', 'BB', 'HB', 'HH', 'HE', 'MV', 'NI', 'NW', 'RP', 'SL', 'SN', 'ST', 'SH', 'TH'));
