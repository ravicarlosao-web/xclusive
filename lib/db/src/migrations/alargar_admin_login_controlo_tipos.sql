-- ─────────────────────────────────────────────────────────────────────────────
-- Migration (IDEMPOTENTE, sem perda de dados): alarga o CHECK de admin_login_controlo.tipo
--
-- A migração add_admin_login_protecao.sql criou o CHECK admin_login_controlo_tipo_chk só com 'conta' e 'ip' (login de admin). Os limites de login/registo/recuperação
-- (PR #189) gravam nesta mesma tabela os tipos 'lgc' (login/conta), 'lgi' (login/IP), 'rgi' (registo/IP), 'rge' (registo/email) e 'rci' (recuperar/IP), que o CHECK recusava
-- (erro 23514): os limites falhavam em silêncio. Esta migração substitui o CHECK pelo conjunto de 7 tipos. Não toca em linhas.
-- Se já foi aplicada à mão (como em produção), voltar a corri-la não dá erro nem altera nada. Reversão: lib/db/src/migrations-reversao/reverter_admin_login_controlo_tipos.sql.
-- Cada instrução corre SOZINHA (sem BEGIN/COMMIT).
-- ─────────────────────────────────────────────────────────────────────────────

-- Verificação (ANTES): definição atual do CHECK (1 linha).
SELECT conname, pg_get_constraintdef(oid) AS definicao FROM pg_constraint WHERE conname = 'admin_login_controlo_tipo_chk';

-- Instrução 1 (aplicar sozinha): troca atómica do CHECK (um único ALTER TABLE: nunca fica sem restrição entre os dois passos).
ALTER TABLE admin_login_controlo DROP CONSTRAINT IF EXISTS admin_login_controlo_tipo_chk, ADD CONSTRAINT admin_login_controlo_tipo_chk CHECK (tipo IN ('conta', 'ip', 'lgc', 'lgi', 'rgi', 'rge', 'rci'));

-- Instrução 2 (aplicar sozinha): registo da migração (guarda de migrações do deploy).
INSERT INTO schema_migracoes (nome) VALUES ('alargar_admin_login_controlo_tipos.sql') ON CONFLICT DO NOTHING;

-- Verificação (DEPOIS): o CHECK lista os 7 tipos (1 linha).
SELECT conname, pg_get_constraintdef(oid) AS definicao FROM pg_constraint WHERE conname = 'admin_login_controlo_tipo_chk';
