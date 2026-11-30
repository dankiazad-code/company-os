-- Company OS: Grundschema. Jede fachliche Tabelle trägt company_id (Mandantentrennung).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE companies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  city        text NOT NULL DEFAULT '',
  email       text NOT NULL DEFAULT '',
  preset      text NOT NULL DEFAULT 'handwerk',
  public_key  text NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(9), 'hex'),
  is_demo     boolean NOT NULL DEFAULT false,
  setup_done  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL,
  name              text NOT NULL DEFAULT '',
  password_hash     text NOT NULL,
  is_platform_admin boolean NOT NULL DEFAULT false,
  must_change_pw    boolean NOT NULL DEFAULT true,
  totp_secret       text,
  totp_enabled      boolean NOT NULL DEFAULT false,
  active            boolean NOT NULL DEFAULT true,
  failed_logins     int NOT NULL DEFAULT 0,
  locked_until      timestamptz,
  last_login_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE memberships (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('owner','member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, company_id)
);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id  uuid REFERENCES companies(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  ip          text,
  user_agent  text
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE services (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  position   int NOT NULL DEFAULT 0,
  name       text NOT NULL,
  price      numeric(12,2) NOT NULL DEFAULT 0,
  unit       text NOT NULL DEFAULT 'Pauschal'
);
CREATE INDEX services_company ON services(company_id);

CREATE TABLE counters (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  year       int NOT NULL,
  value      int NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, kind, year)
);

CREATE TABLE customers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no          text NOT NULL,
  name        text NOT NULL,
  contact     text NOT NULL DEFAULT '',
  email       text NOT NULL DEFAULT '',
  phone       text NOT NULL DEFAULT '',
  city        text NOT NULL DEFAULT '',
  source      text NOT NULL DEFAULT 'Telefon',
  stage       text NOT NULL DEFAULT 'Lead' CHECK (stage IN ('Lead','Angebot','Auftrag','Kunde')),
  consent     boolean NOT NULL DEFAULT false,
  consent_at  timestamptz,
  note        text NOT NULL DEFAULT '',
  anonymized  boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, no)
);
CREATE INDEX customers_company ON customers(company_id);

CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no          text NOT NULL,
  type        text NOT NULL CHECK (type IN ('Angebot','Auftrag','Rechnung')),
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  service     text NOT NULL,
  qty         numeric(12,2) NOT NULL DEFAULT 1,
  price       numeric(12,2) NOT NULL DEFAULT 0,
  amount      numeric(12,2) NOT NULL DEFAULT 0,
  status      text NOT NULL,
  date        timestamptz NOT NULL DEFAULT now(),
  due         timestamptz,
  paid_at     timestamptz,
  reminded    int NOT NULL DEFAULT 0,
  second_dun  boolean NOT NULL DEFAULT false,
  followed_up boolean NOT NULL DEFAULT false,
  from_no     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, no)
);
CREATE INDEX documents_company ON documents(company_id);

CREATE TABLE flow_settings (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  flow_id    int NOT NULL,
  enabled    boolean NOT NULL,
  PRIMARY KEY (company_id, flow_id)
);

CREATE TABLE activity_log (
  id         bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  flow       int,
  text       text NOT NULL,
  human      boolean NOT NULL DEFAULT false,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_company ON activity_log(company_id, created_at DESC);

-- Änderungsprotokoll: wird nur angehängt, nie geändert.
CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  company_id uuid REFERENCES companies(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  user_label text NOT NULL DEFAULT '',
  action     text NOT NULL,
  ip         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_company ON audit_log(company_id, created_at DESC);
