-- PR 21 — Mensagens prioritárias. PASSO 2 de 4 (NADA FOI EXECUTADO: para REVER antes de aplicar).
-- Colunas novas, todas ADITIVAS (a aplicação antiga continua a funcionar: os valores por omissão deixam tudo como estava).
--   users:    mensagens_prioritarias_ativo (false por omissão = desligado para todas as contas), preco_mensagem_prioritaria (NULL)
--   messages: prioritaria (false), valor_prioritaria (NULL), compra_prioritaria_id (NULL → purchases.id)
-- ADD COLUMN com valor por omissão constante é só metadados no PostgreSQL 11+ (não reescreve as tabelas). Os CHECK entram NOT VALID (rápidos, só valem para linhas novas)
-- e validam-se no passo 4.
BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS mensagens_prioritarias_ativo boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS preco_mensagem_prioritaria numeric(10,2);

ALTER TABLE users ADD CONSTRAINT users_msg_prioritaria_preco_chk
  CHECK (preco_mensagem_prioritaria IS NULL OR preco_mensagem_prioritaria > 0) NOT VALID;
ALTER TABLE users ADD CONSTRAINT users_msg_prioritaria_ativo_preco_chk
  CHECK (mensagens_prioritarias_ativo = false OR preco_mensagem_prioritaria IS NOT NULL) NOT VALID;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS prioritaria boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS valor_prioritaria numeric(10,2),
  ADD COLUMN IF NOT EXISTS compra_prioritaria_id integer REFERENCES purchases(id) ON DELETE RESTRICT;

ALTER TABLE messages ADD CONSTRAINT messages_prioritaria_chk CHECK (
  (prioritaria AND valor_prioritaria IS NOT NULL AND valor_prioritaria > 0 AND compra_prioritaria_id IS NOT NULL)
  OR (NOT prioritaria AND valor_prioritaria IS NULL AND compra_prioritaria_id IS NULL)
) NOT VALID;

COMMIT;
