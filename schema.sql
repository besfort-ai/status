-- One row for each service, for each of its hours and for each of its days. The checker deletes hours
-- after 2 days, and days and outages after 90.
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY, checked INTEGER NOT NULL, up INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hours (
  service TEXT NOT NULL, hour INTEGER NOT NULL,
  checks INTEGER NOT NULL, good INTEGER NOT NULL,
  PRIMARY KEY (service, hour)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS days (
  service TEXT NOT NULL, day INTEGER NOT NULL,
  checks INTEGER NOT NULL, good INTEGER NOT NULL,
  PRIMARY KEY (service, day)
) WITHOUT ROWID;
-- told_down and told_up are set once the alarm has gone out, so a failed one is sent again.
CREATE TABLE IF NOT EXISTS outages (
  service TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER, reason TEXT NOT NULL,
  told_down INTEGER NOT NULL DEFAULT 0, told_up INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (service, started)
) WITHOUT ROWID;
