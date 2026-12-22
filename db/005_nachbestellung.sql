-- Automatische Nachbestellung: Regel je Artikel, Bestellvorschläge mit Freigabe, stornierbare Einkaufsbestellungen.

ALTER TABLE articles
  ADD COLUMN reorder_at          int CHECK (reorder_at >= 0),   -- Meldebestand in Einheiten; leer = keine automatische Nachbestellung
  ADD COLUMN reorder_qty         int CHECK (reorder_qty > 0),   -- übliche Bestellmenge in Einheiten
  ADD COLUMN supplier            text NOT NULL DEFAULT '',
  ADD COLUMN supplier_email      text NOT NULL DEFAULT '',
  ADD COLUMN reorder_pause_until timestamptz,                   -- nach „Nicht nötig“ eine Weile keinen neuen Vorschlag
  ADD CONSTRAINT articles_reorder_rule CHECK ((reorder_at IS NULL) = (reorder_qty IS NULL));

ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_status_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_status_check CHECK (status IN ('offen', 'erhalten', 'storniert'));

CREATE TABLE reorders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  article_id  uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  qty_units   int  NOT NULL CHECK (qty_units > 0),
  supplier    text NOT NULL,
  status      text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'bestellt', 'abgelehnt', 'entfallen')),
  po_id       uuid REFERENCES purchase_orders(id) ON DELETE SET NULL,
  decided_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reorders_company ON reorders(company_id, created_at DESC);
CREATE UNIQUE INDEX reorders_open_uq ON reorders(article_id) WHERE status = 'offen'; -- je Artikel höchstens ein offener Vorschlag
