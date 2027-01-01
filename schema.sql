-- One row for each service, for each of its hours and for each of its days. The checker deletes hours
-- after 2 days, and days, ended outages and messages after 90. In hours and days, ms is the sum over
-- all good checks.
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY, checked INTEGER NOT NULL, up INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hours (
  service TEXT NOT NULL, hour INTEGER NOT NULL,
  checks INTEGER NOT NULL, good INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (service, hour)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS days (
  service TEXT NOT NULL, day INTEGER NOT NULL,
  checks INTEGER NOT NULL, good INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY (service, day)
) WITHOUT ROWID;
-- told_down and told_up say who accepted the alarm and its end, so a failed one is sent again: 0 is nobody.
-- Otherwise it is a sum of 1 for Telegram and 2 for the webhook, and of 4 for Telegram and 8 for the webhook
-- when that one still has to accept it.
CREATE TABLE IF NOT EXISTS outages (
  service TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER, reason TEXT NOT NULL,
  told_down INTEGER NOT NULL DEFAULT 0, told_up INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (service, started)
) WITHOUT ROWID;
-- The messages that went out, and in accepted who accepted them, with the same numbers.
CREATE TABLE IF NOT EXISTS messages (
  sent INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, accepted INTEGER NOT NULL,
  PRIMARY KEY (kind, text, sent)
) WITHOUT ROWID;
-- What you add to the page with all checks: your own script in the row 'checks', the newest list of
-- numbers you sent in the row 'numbers', the newest telemetry in the row 'telemetry', and pushed
-- expiry dates in the row 'expiries', as JSON with their time of arrival. Without a row nothing is added.
CREATE TABLE IF NOT EXISTS extras (name TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID;
