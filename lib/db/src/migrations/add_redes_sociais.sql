-- ─────────────────────────────────────────────────────────────────────────────
-- Migration (ADITIVA): redes sociais da criadora no perfil público.
--
-- Acrescenta UMA coluna a users: redes_sociais jsonb NOT NULL DEFAULT '{}' (só a forma canónica de cada rede, sem «https://»,
-- p. ex. {"instagram": "instagram.com/ana", "tiktok": "tiktok.com/@ana"}), mais um CHECK a garantir que é sempre um objeto JSON.
-- Todas as contas existentes ficam com '{}' (sem redes). Não altera nem apaga nenhuma linha ou coluna existente. O valor por omissão é constante,
-- por isso o Postgres não reescreve a tabela (rápido, sem bloqueio longo). Idempotente (pode correr mais de uma vez).
-- Aplicar ANTES do deploy do código novo (o código passa a ler e a escrever esta coluna). Reversão: lib/db/src/migrations-reversao/reverter_redes_sociais.sql.
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES): 0 = a coluna ainda não existe.
SELECT count(*) AS coluna_ja_existe FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'redes_sociais';

-- Instrução 1 (aplicar sozinha): a coluna.
ALTER TABLE users ADD COLUMN IF NOT EXISTS redes_sociais jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Instrução 2 (aplicar sozinha): só aceita objetos JSON.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_redes_sociais_obj_chk') THEN
    ALTER TABLE users ADD CONSTRAINT users_redes_sociais_obj_chk CHECK (jsonb_typeof(redes_sociais) = 'object');
  END IF;
END $$;

-- Instrução 3 (aplicar sozinha): registo da migração (guarda de migrações do deploy).
INSERT INTO schema_migracoes (nome) VALUES ('add_redes_sociais.sql') ON CONFLICT DO NOTHING;

-- Verificação (DEPOIS): 1 coluna e 1 constraint; todas as contas existentes com '{}'.
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'redes_sociais') AS coluna,
       (SELECT count(*) FROM pg_constraint WHERE conname = 'users_redes_sociais_obj_chk') AS constraint_obj,
       (SELECT count(*) FROM users WHERE redes_sociais <> '{}'::jsonb) AS contas_com_redes;
