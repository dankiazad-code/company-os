-- Handy-App, Ausbau: Team-Chat, Lagerplan für die Wegführung, Stempelstellen (NFC-Chip oder QR), Zählen per Foto.
-- Bestehende Daten bleiben unverändert.
CREATE TABLE chat_messages (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  text        text NOT NULL,             -- beim Löschen wird der Text wirklich entfernt
  written_at  timestamptz NOT NULL,      -- Uhrzeit am Handy, kann bei Nachgereichtem früher liegen
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX chat_messages_company ON chat_messages(company_id, id);
CREATE INDEX chat_messages_user ON chat_messages(user_id);

CREATE TABLE chat_reads (
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_id     bigint NOT NULL,
  PRIMARY KEY (company_id, user_id)
);

-- Raster von oben: { w, h, m, start:[x,y], blocks:[[x,y]], places:{ <Lagerplatz-ID>: [x,y] } }
CREATE TABLE warehouse_plans (
  company_id  uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  plan        jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clock_points (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        text NOT NULL,
  token       text NOT NULL UNIQUE,      -- steht in der Adresse auf dem Chip
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clock_points_company ON clock_points(company_id);
-- Name der Stempelstelle als Text, damit alte Zeiten lesbar bleiben, wenn die Stelle gelöscht wird
ALTER TABLE time_entries ADD COLUMN start_via text NOT NULL DEFAULT '', ADD COLUMN end_via text NOT NULL DEFAULT '';

-- Fotos zum Zählen gehen nur an den KI-Dienst, wenn der Inhaber das eingeschaltet hat
ALTER TABLE companies ADD COLUMN ai_photo_on boolean NOT NULL DEFAULT false;
