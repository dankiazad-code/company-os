-- Chatbot für die Website: Einstellungen, gepflegte Antworten, offene Fragen.
-- Gesprächsverläufe werden nicht gespeichert; nur eine abgeschickte Anfrage landet als Kunde im System.
CREATE TABLE chat_settings (
  company_id  uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  enabled     boolean NOT NULL DEFAULT false,
  ai_enabled  boolean NOT NULL DEFAULT false,
  greeting    text NOT NULL DEFAULT '',
  privacy_url text NOT NULL DEFAULT ''
);

CREATE TABLE chat_answers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  position   int NOT NULL DEFAULT 0,
  question   text NOT NULL,
  keywords   text NOT NULL DEFAULT '',
  answer     text NOT NULL DEFAULT ''
);
CREATE INDEX chat_answers_company ON chat_answers(company_id, position);

-- Fragen, auf die es keine Antwort gab (ohne Name und IP, nach 30 Tagen gelöscht)
CREATE TABLE chat_open_questions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  text       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_open_company ON chat_open_questions(company_id, created_at DESC);
