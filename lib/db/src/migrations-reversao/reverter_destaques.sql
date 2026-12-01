-- ─────────────────────────────────────────────────────────────────────────────
-- REVERSÃO de add_destaques.sql. NÃO está em migrations/ de propósito. ATENÇÃO: apaga as 2 tabelas e o que tiverem (os destaques das criadoras e os seus itens; os posts
-- NÃO se apagam, só deixam de estar em destaques). Antes: reverter o deploy (o código novo usa estas tabelas).
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES): o que se perde.
SELECT (SELECT count(*) FROM destaques) AS destaques, (SELECT count(*) FROM destaque_itens) AS itens;

-- Instrução 1 (aplicar sozinha):
DROP TABLE IF EXISTS destaque_itens;

-- Instrução 2 (aplicar sozinha):
DROP TABLE IF EXISTS destaques;

-- Instrução 3: desregista a migração.
DELETE FROM schema_migracoes WHERE nome = 'add_destaques.sql';
