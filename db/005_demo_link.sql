-- Demo zum Anklicken: ein geheimer Link, jeder Besucher bekommt eine eigene, befristete Musterfirma.
CREATE TABLE demo_links (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key        text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  visits     int NOT NULL DEFAULT 0,
  last_visit timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE companies
  ADD COLUMN demo_link_id    uuid REFERENCES demo_links(id) ON DELETE SET NULL,
  ADD COLUMN demo_expires_at timestamptz; -- gesetzt = Musterfirma eines Demo-Besuchers, wird danach gelöscht
ALTER TABLE users ADD COLUMN is_demo_visitor boolean NOT NULL DEFAULT false;
CREATE INDEX companies_demo_expires ON companies(demo_expires_at) WHERE demo_expires_at IS NOT NULL;
