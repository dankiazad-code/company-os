-- Mehrere Positionen je Beleg, echte Chargen je Entnahmezeile, geprüfte Annahme und Bestellnummer des Kunden.
-- documents und picks behalten ihre Kopfwerte (Summen bzw. erste Zeile); Einzelheiten stehen in document_lines und pick_lines.

ALTER TABLE articles ADD COLUMN vat_rate numeric(5,2) CHECK (vat_rate BETWEEN 0 AND 30); -- leer = Steuersatz der Firma

ALTER TABLE documents
  ADD COLUMN customer_ref text NOT NULL DEFAULT '',
  ADD COLUMN request_key  text NOT NULL DEFAULT '', -- Schlüssel des Formulars gegen doppeltes Anlegen
  ADD COLUMN delivered_at timestamptz;              -- Leistungsdatum der Rechnung
CREATE UNIQUE INDEX documents_request_key_uq ON documents(company_id, request_key) WHERE request_key <> '';
ALTER TABLE documents DROP CONSTRAINT documents_type_check;
ALTER TABLE documents ADD CONSTRAINT documents_type_check CHECK (type IN ('Angebot','Auftrag','Rechnung','Storno'));
UPDATE documents r SET delivered_at = dn.delivered_at
  FROM documents o JOIN delivery_notes dn ON dn.order_id = o.id
 WHERE r.type = 'Rechnung' AND o.type = 'Auftrag' AND o.company_id = r.company_id AND o.no = r.from_no;
-- Lagerware gibt es nur in ganzen Einheiten. Offene Belege mit krummer Menge laufen wie bisher als freie Leistung weiter.
UPDATE documents d SET article_id = NULL
 WHERE article_id IS NOT NULL AND qty <> trunc(qty) AND type IN ('Angebot','Auftrag') AND status NOT IN ('erledigt','storniert')
   AND NOT EXISTS (SELECT 1 FROM picks p WHERE p.order_id = d.id);
-- dieselbe Bestellnummer desselben Kunden ergibt nie zwei Aufträge
CREATE UNIQUE INDEX documents_customer_ref_uq ON documents(company_id, customer_id, lower(customer_ref)) WHERE type = 'Auftrag' AND customer_ref <> '' AND status <> 'storniert';

CREATE TABLE document_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  pos         int  NOT NULL,
  article_id  uuid REFERENCES articles(id) ON DELETE SET NULL, -- gesetzt = Lagerposition
  service     text NOT NULL,
  unit        text NOT NULL DEFAULT 'Pauschal',
  qty         numeric(12,2) NOT NULL,
  price       numeric(12,2) NOT NULL,
  amount      numeric(12,2) NOT NULL,
  vat_rate    numeric(5,2)  NOT NULL,
  UNIQUE (document_id, pos)
);
CREATE INDEX document_lines_company ON document_lines(company_id);

INSERT INTO document_lines(company_id, document_id, pos, article_id, service, unit, qty, price, amount, vat_rate)
  SELECT company_id, id, 1, article_id, service, unit, qty, price, amount, vat_rate FROM documents;

CREATE TABLE pick_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  pick_id       uuid NOT NULL REFERENCES picks(id) ON DELETE CASCADE,
  pos           int  NOT NULL, -- Zeile im Entnahmeauftrag, auch Bezug in stock_moves
  line_id       uuid NOT NULL REFERENCES document_lines(id) ON DELETE CASCADE,
  article_id    uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  qty_units     int  NOT NULL CHECK (qty_units > 0),
  qty_base      int  NOT NULL CHECK (qty_base > 0),
  from_loc      uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  batch         text NOT NULL DEFAULT '',
  best_before   date,
  damaged_units int  NOT NULL DEFAULT 0 CHECK (damaged_units >= 0),
  missing_units int  NOT NULL DEFAULT 0 CHECK (missing_units >= 0),
  UNIQUE (pick_id, pos),
  CHECK (damaged_units + missing_units <= qty_units)
);
CREATE INDEX pick_lines_company ON pick_lines(company_id, article_id);
CREATE INDEX pick_lines_batch ON pick_lines(company_id, lower(batch));

INSERT INTO pick_lines(company_id, pick_id, pos, line_id, article_id, qty_units, qty_base, from_loc, batch, best_before)
  SELECT p.company_id, p.id, 1, l.id, p.article_id, p.qty_units, p.qty_base, p.from_loc, p.batch, p.best_before
    FROM picks p JOIN document_lines l ON l.document_id = p.order_id AND l.pos = 1;

ALTER TABLE delivery_notes
  ADD COLUMN deviation      text NOT NULL DEFAULT '' CHECK (deviation IN ('', 'offen', 'geklaert')),
  ADD COLUMN deviation_note text NOT NULL DEFAULT '',
  ADD COLUMN cleared_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN cleared_at     timestamptz;

-- Eine Bewegung je Beleg UND Zeile (line_no = pick_lines.pos, Wareneingang = 0): mehrere Zeilen gehen, Doppelbuchung nicht.
ALTER TABLE stock_moves ADD COLUMN line_no int NOT NULL DEFAULT 0;
UPDATE stock_moves SET line_no = 1 WHERE kind IN ('entnahme', 'ausgang');
ALTER TABLE stock_moves DROP CONSTRAINT stock_moves_company_id_kind_ref_key;
ALTER TABLE stock_moves ADD CONSTRAINT stock_moves_once UNIQUE (company_id, kind, ref, line_no);
