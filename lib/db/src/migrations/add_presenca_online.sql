-- ─────────────────────────────────────────────────────────────────────────────
-- Migration (ADITIVA): presença «online» no perfil público da criadora (ponto verde).
--
-- Acrescenta 2 colunas a users, sem apagar nem alterar nada existente:
--   ultimo_acesso_em  timestamp NULL                      — último pedido autenticado bem-sucedido (a API grava no máximo 1x/minuto por utilizador).
--                                                           Nunca é devolvido por nenhuma rota: só serve para calcular o booleano «online» (menos de 3 minutos).
--   mostrar_online    boolean NOT NULL DEFAULT true       — preferência da criadora («Mostrar quando estou online»); ligada por defeito.
-- Em PostgreSQL ≥ 11 o ADD COLUMN com valor por omissão constante não reescreve a tabela. Idempotente. Sem histórico de presença.
-- Aplicar ANTES do deploy do código novo. Reversão: lib/db/src/migrations-reversao/reverter_presenca_online.sql.
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES): 0 = as colunas ainda não existem.
SELECT count(*) AS colunas_ja_existem FROM information_schema.columns WHERE table_name = 'users' AND column_name IN ('ultimo_acesso_em', 'mostrar_online');

-- Instrução 1 (aplicar sozinha): último acesso.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ultimo_acesso_em timestamp;

-- Instrução 2 (aplicar sozinha): preferência de mostrar «online».
ALTER TABLE users ADD COLUMN IF NOT EXISTS mostrar_online boolean NOT NULL DEFAULT true;

-- Instrução 3 (aplicar sozinha): registo da migração (guarda de migrações do deploy).
INSERT INTO schema_migracoes (nome) VALUES ('add_presenca_online.sql') ON CONFLICT DO NOTHING;

-- Verificação (DEPOIS): 2 colunas; todas as contas com mostrar_online = true e ultimo_acesso_em nulo.
SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'users' AND column_name IN ('ultimo_acesso_em', 'mostrar_online') ORDER BY column_name;
SELECT count(*) FILTER (WHERE mostrar_online) AS com_online_ligado, count(*) FILTER (WHERE ultimo_acesso_em IS NOT NULL) AS com_acesso, count(*) AS total FROM users;
