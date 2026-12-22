-- Kundenportal: eigene Zugänge für Kunden der Firma, vollständig getrennt von den Mitarbeiter-Zugängen (users).
-- Das Portal ist für jede Firma ausgeschaltet, bis der Inhaber es einschaltet.
ALTER TABLE companies ADD COLUMN portal_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE portal_users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id    uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  email          text NOT NULL,
  name           text NOT NULL,
  password_hash  text NOT NULL,
  must_change_pw boolean NOT NULL DEFAULT true,
  failed_logins  int NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  last_login_at  timestamptz,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX portal_users_email_uq ON portal_users(company_id, lower(email)); -- je Firma gehört eine E-Mail zu genau einem Kunden
CREATE INDEX portal_users_customer ON portal_users(customer_id);

CREATE TABLE portal_sessions (
  token_hash     text PRIMARY KEY,
  portal_user_id uuid NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_seen      timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL
);
CREATE INDEX portal_sessions_user ON portal_sessions(portal_user_id);
CREATE INDEX IF NOT EXISTS documents_customer ON documents(company_id, customer_id);
