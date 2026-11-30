-- Rechnungsangaben der Firma, Steuersatz je Beleg, Postausgang für E-Mails.
ALTER TABLE companies
  ADD COLUMN street        text NOT NULL DEFAULT '',
  ADD COLUMN zip           text NOT NULL DEFAULT '',
  ADD COLUMN phone         text NOT NULL DEFAULT '',
  ADD COLUMN tax_no        text NOT NULL DEFAULT '',
  ADD COLUMN vat_id        text NOT NULL DEFAULT '',
  ADD COLUMN iban          text NOT NULL DEFAULT '',
  ADD COLUMN bank          text NOT NULL DEFAULT '',
  ADD COLUMN vat_rate      numeric(5,2) NOT NULL DEFAULT 19,
  ADD COLUMN small_business boolean NOT NULL DEFAULT false,
  ADD COLUMN review_url    text NOT NULL DEFAULT '',
  ADD COLUMN website_hero  text NOT NULL DEFAULT '';

ALTER TABLE customers
  ADD COLUMN street text NOT NULL DEFAULT '',
  ADD COLUMN zip    text NOT NULL DEFAULT '';

ALTER TABLE documents
  ADD COLUMN unit     text NOT NULL DEFAULT 'Pauschal',
  ADD COLUMN vat_rate numeric(5,2) NOT NULL DEFAULT 19,
  ADD COLUMN vat      numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN gross    numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN created_by uuid REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE outbox (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  flow        int,
  to_addr     text NOT NULL,
  subject     text NOT NULL,
  body        text NOT NULL,
  status      text NOT NULL DEFAULT 'wartet' CHECK (status IN ('wartet','gesendet','fehler','ohne_versand')),
  error       text,
  attempts    int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);
CREATE INDEX outbox_company ON outbox(company_id, created_at DESC);
CREATE INDEX outbox_pending ON outbox(status) WHERE status = 'wartet';
