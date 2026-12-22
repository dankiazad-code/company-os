-- Handy-App: Barcodes je Artikel, Zeiterfassung, Fotos, Verknüpfung Benutzer ↔ Lager-Team.

ALTER TABLE staff ADD COLUMN user_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX staff_user_uq ON staff(company_id, user_id) WHERE user_id IS NOT NULL;

CREATE TABLE article_barcodes (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code       text NOT NULL,                       -- GTIN einheitlich 14-stellig, sonst wie gelesen in Großbuchstaben
  article_id uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, code)
);
CREATE INDEX article_barcodes_article ON article_barcodes(article_id);

-- Eine Zeile je Arbeitsabschnitt. Endet er mit 'pause', ist die Lücke bis zum nächsten Abschnitt die Pause.
CREATE TABLE time_entries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  ended_at   timestamptz,
  end_kind   text NOT NULL DEFAULT '' CHECK (end_kind IN ('', 'pause', 'ende')),
  corrected  boolean NOT NULL DEFAULT false,      -- nachgetragen oder geändert
  note       text NOT NULL DEFAULT '',            -- Grund der Korrektur
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  CHECK ((ended_at IS NULL) = (end_kind = ''))
);
CREATE UNIQUE INDEX time_entries_open_uq ON time_entries(company_id, user_id) WHERE ended_at IS NULL;
CREATE INDEX time_entries_user ON time_entries(company_id, user_id, started_at);

CREATE TABLE photos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('beleg', 'schaden', 'lieferung', 'sonstiges')),
  note             text NOT NULL DEFAULT '',
  customer_id      uuid REFERENCES customers(id) ON DELETE CASCADE,
  delivery_note_id uuid REFERENCES delivery_notes(id) ON DELETE CASCADE,
  bytes            bytea NOT NULL,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX photos_company ON photos(company_id, created_at DESC);
CREATE INDEX photos_customer ON photos(customer_id);
CREATE INDEX photos_dn ON photos(delivery_note_id);
ALTER TABLE photos ADD COLUMN article_id uuid REFERENCES articles(id) ON DELETE SET NULL;

-- Unterschriften bei Übergabe (Fahrer) und Zustellung (Empfänger)
CREATE TABLE signatures (
  delivery_note_id uuid NOT NULL REFERENCES delivery_notes(id) ON DELETE CASCADE,
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role             text NOT NULL CHECK (role IN ('fahrer', 'empfaenger')),
  name             text NOT NULL,
  png              bytea NOT NULL,
  signed_at        timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (delivery_note_id, role)
);

-- Jede Buchung der App trägt einen Schlüssel. Kommt sie nach einem Funkloch zweimal an, wird sie nur einmal ausgeführt.
CREATE TABLE app_requests (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        text NOT NULL,
  response   jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, key)
);

CREATE TABLE app_settings (key text PRIMARY KEY, value jsonb NOT NULL); -- Schlüsselpaar für Push-Nachrichten
CREATE TABLE push_subscriptions (
  endpoint   text PRIMARY KEY,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_company ON push_subscriptions(company_id);
CREATE TABLE push_queue (
  id             bigserial PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  tag            text NOT NULL DEFAULT '',
  title          text NOT NULL,
  body           text NOT NULL DEFAULT '',
  url            text NOT NULL DEFAULT '/app/',
  user_ids       uuid[],                          -- leer = alle Mitarbeiter der Firma
  except_user_id uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
