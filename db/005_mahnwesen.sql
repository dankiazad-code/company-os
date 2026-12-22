-- Zahlungsziel, Teilzahlungen und Mahnstufen. Stufen in documents.reminded: 0 keine, 1 Zahlungserinnerung, 2 1. Mahnung, 3 2. Mahnung.
ALTER TABLE companies
  ADD COLUMN pay_days     int NOT NULL DEFAULT 14 CHECK (pay_days BETWEEN 0 AND 180),
  ADD COLUMN dun_days1    int NOT NULL DEFAULT 3,  -- Tage nach Fälligkeit
  ADD COLUMN dun_days2    int NOT NULL DEFAULT 14,
  ADD COLUMN dun_days3    int NOT NULL DEFAULT 28,
  ADD COLUMN dun_fee2     numeric(12,2) NOT NULL DEFAULT 0 CHECK (dun_fee2 >= 0),
  ADD COLUMN dun_fee3     numeric(12,2) NOT NULL DEFAULT 0 CHECK (dun_fee3 >= 0),
  ADD COLUMN dun_interest numeric(5,2)  NOT NULL DEFAULT 0 CHECK (dun_interest BETWEEN 0 AND 30), -- % im Jahr, 0 = keine Zinsen
  ADD CONSTRAINT companies_dun_order CHECK (dun_days1 >= 1 AND dun_days2 > dun_days1 AND dun_days3 > dun_days2);

ALTER TABLE customers ADD COLUMN pay_days int CHECK (pay_days BETWEEN 0 AND 180); -- leer = Zahlungsziel der Firma

ALTER TABLE documents
  ADD COLUMN paid          numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN dun_at        timestamptz, -- letzte Mahnstufe
  ADD COLUMN dun_hold      boolean NOT NULL DEFAULT false,
  ADD COLUMN dun_hold_note text NOT NULL DEFAULT '';

CREATE TABLE payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  amount      numeric(12,2) NOT NULL CHECK (amount >= 0),
  paid_at     timestamptz NOT NULL,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_document ON payments(document_id);
CREATE INDEX payments_company ON payments(company_id);

-- Jede Mahnstufe mit den Beträgen, wie sie dem Kunden genannt wurden
CREATE TABLE dunnings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  level       int NOT NULL CHECK (level BETWEEN 1 AND 3),
  open        numeric(12,2) NOT NULL, -- offener Rechnungsbetrag
  fee         numeric(12,2) NOT NULL DEFAULT 0, -- Gebühren aller bisherigen Stufen zusammen
  interest    numeric(12,2) NOT NULL DEFAULT 0, -- Zinsen seit Fälligkeit
  pay_until   timestamptz NOT NULL,
  mailed      boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, level)
);
CREATE INDEX dunnings_company ON dunnings(company_id);

-- Bestand übernehmen: bezahlte Rechnungen gelten als eine volle Zahlung, die alte „2. Mahnung“ ist die letzte Stufe
INSERT INTO payments(company_id, document_id, amount, paid_at)
  SELECT company_id, id, gross, COALESCE(paid_at, date) FROM documents WHERE type = 'Rechnung' AND status = 'bezahlt';
UPDATE documents SET paid = gross WHERE type = 'Rechnung' AND status = 'bezahlt';
UPDATE documents d SET reminded = CASE WHEN second_dun THEN 3 ELSE 1 END,
    dun_at = COALESCE((SELECT max(o.created_at) FROM outbox o WHERE o.document_id = d.id AND o.flow = 7), d.due, d.date)
  WHERE type = 'Rechnung' AND (reminded > 0 OR second_dun);
ALTER TABLE documents DROP COLUMN second_dun;
