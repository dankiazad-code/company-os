-- Zwei-Faktor-Codes gelten nur einmal; Stand der Datensicherung für die Administration.
ALTER TABLE users ADD COLUMN totp_last_step bigint;

CREATE TABLE backup_status (
  kind     text PRIMARY KEY CHECK (kind IN ('lokal', 'extern', 'probe')),
  ok       boolean NOT NULL,
  info     text NOT NULL DEFAULT '',
  last_run timestamptz NOT NULL DEFAULT now(),
  last_ok  timestamptz
);
