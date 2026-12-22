-- Schichtplan mit Tausch, Abwesenheiten (Urlaub, Krankmeldung) und Schulungen.
-- Grundlage sind die bestehenden Zugänge (users/memberships), keine zweite Personentabelle.

CREATE TABLE team_profiles (
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vacation_days numeric(4,1) CHECK (vacation_days BETWEEN 0 AND 99),   -- Jahresanspruch; leer = noch nicht hinterlegt
  work_days     int[] NOT NULL DEFAULT '{1,2,3,4,5}',                  -- 1 = Montag … 7 = Sonntag
  PRIMARY KEY (company_id, user_id)
);

CREATE TABLE shifts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,             -- leer = offene Schicht
  day        date NOT NULL,
  start_time time NOT NULL,
  end_time   time NOT NULL CHECK (end_time <> start_time),             -- kleiner als Beginn = endet am Folgetag
  break_min  int NOT NULL DEFAULT 0 CHECK (break_min BETWEEN 0 AND 240),
  area       text NOT NULL DEFAULT '',
  note       text NOT NULL DEFAULT '',
  published  boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shifts_day ON shifts(company_id, day);
CREATE INDEX shifts_user ON shifts(user_id, day);

-- Tausch, Abgabe und Übernahme offener Schichten: erst sagt die andere Person zu, dann entscheidet der Inhaber.
CREATE TABLE shift_swaps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  shift_id        uuid NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  from_user       uuid REFERENCES users(id) ON DELETE CASCADE,         -- leer = Übernahme einer offenen Schicht
  to_user         uuid REFERENCES users(id) ON DELETE CASCADE,         -- leer = Anfrage an alle
  return_shift_id uuid REFERENCES shifts(id) ON DELETE CASCADE,        -- Gegenschicht bei echtem Tausch
  accepted_by     uuid REFERENCES users(id) ON DELETE CASCADE,
  note            text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen','zugesagt','genehmigt','abgelehnt','zurueckgezogen')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE UNIQUE INDEX shift_swaps_active ON shift_swaps(shift_id) WHERE status IN ('offen','zugesagt');
CREATE INDEX shift_swaps_company ON shift_swaps(company_id, created_at);

-- Krankmeldungen sind Gesundheitsdaten (Art. 9 DSGVO): nur Beginn und voraussichtliches Ende.
-- Die Datenbank selbst lässt dort keinen Freitext zu.
CREATE TABLE absences (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('urlaub','krank')),
  from_date  date NOT NULL,
  to_date    date NOT NULL,
  note       text NOT NULL DEFAULT '',
  status     text NOT NULL CHECK (status IN ('beantragt','genehmigt','abgelehnt','gemeldet','gesehen')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (to_date >= from_date),
  CHECK (kind <> 'krank' OR note = ''),
  CHECK ((kind = 'krank') = (status IN ('gemeldet','gesehen')))
);
CREATE INDEX absences_company ON absences(company_id, from_date);

CREATE TABLE trainings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title       text NOT NULL,
  summary     text NOT NULL DEFAULT '',
  body        text NOT NULL DEFAULT '',
  required    boolean NOT NULL DEFAULT true,
  published   boolean NOT NULL DEFAULT false,
  revision    int NOT NULL DEFAULT 1,                                  -- erhöht = alle bestätigen neu
  video_file  text,
  video_size  bigint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trainings_company ON trainings(company_id, created_at);

CREATE TABLE training_done (
  training_id uuid NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision    int NOT NULL,
  done_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (training_id, user_id, revision)
);
