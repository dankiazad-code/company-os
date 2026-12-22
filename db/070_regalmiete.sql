-- Vermietete Regalplätze: ein Vertrag je Mieter, darin die Plätze mit eigener Laufzeit, dazu die berechneten Monate.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE documents ADD COLUMN period text NOT NULL DEFAULT ''; -- Leistungszeitraum statt Leistungsdatum

CREATE TABLE rentals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no            text NOT NULL,
  customer_id   uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE, -- laufende Verträge sperren das Löschen in ops.eraseCustomer
  vat_rate      numeric(5,2) NOT NULL DEFAULT 19 CHECK (vat_rate BETWEEN 0 AND 30),
  notice_months int  NOT NULL DEFAULT 1 CHECK (notice_months BETWEEN 0 AND 24),
  goods         text NOT NULL DEFAULT '',
  note          text NOT NULL DEFAULT '',
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, no)
);
CREATE INDEX rentals_customer ON rentals(customer_id);

CREATE TABLE rental_spaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  rental_id   uuid NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  price       numeric(12,2) NOT NULL CHECK (price >= 0), -- netto je Monat
  start_date  date NOT NULL,
  end_date    date,          -- letzter Miettag, leer = unbefristet
  bill_from   date NOT NULL, -- frühere Monate wurden außerhalb von Company OS berechnet
  CHECK (end_date IS NULL OR end_date >= start_date),
  CHECK (bill_from >= start_date),
  -- ein Platz ist nie zweimal gleichzeitig vermietet
  CONSTRAINT rental_spaces_once EXCLUDE USING gist (location_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);
CREATE INDEX rental_spaces_rental ON rental_spaces(rental_id);
CREATE INDEX rental_spaces_company ON rental_spaces(company_id);

-- Berechnete Zeiträume. Wird die Rechnung storniert, ist der Monat wieder offen.
CREATE TABLE rental_charges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  space_id    uuid NOT NULL REFERENCES rental_spaces(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  from_date   date NOT NULL,
  to_date     date NOT NULL,
  UNIQUE (document_id, space_id, from_date)
);
CREATE INDEX rental_charges_space ON rental_charges(space_id);

-- Für welchen Monat der Hinweis „Miete wartet auf Freigabe“ schon im Protokoll steht
ALTER TABLE companies ADD COLUMN rent_noted date;
