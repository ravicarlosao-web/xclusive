-- ─────────────────────────────────────────────────────────────────────────────
-- REVERSÃO de add_redes_sociais.sql. NÃO está em migrations/ de propósito. ATENÇÃO: apaga a coluna users.redes_sociais e o que tiver (as redes
-- sociais que as criadoras tenham guardado; não há outra cópia). Antes: reverter o deploy (o código novo lê e escreve esta coluna).
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES): o que se perde.
SELECT count(*) AS contas_com_redes FROM users WHERE redes_sociais <> '{}'::jsonb;

-- Instrução 1 (aplicar sozinha): a constraint.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_redes_sociais_obj_chk;

-- Instrução 2 (aplicar sozinha): a coluna.
ALTER TABLE users DROP COLUMN IF EXISTS redes_sociais;

-- Instrução 3: desregista a migração.
DELETE FROM schema_migracoes WHERE nome = 'add_redes_sociais.sql';
