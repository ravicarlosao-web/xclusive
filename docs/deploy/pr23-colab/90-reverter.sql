-- PR 23 — Colab. REVERSÃO (NADA FOI EXECUTADO). Só depois de o código do PR 23 ter sido retirado (a versão antiga não usa nada disto).
-- ATENÇÃO 1: apagar `colaboracoes` perde o registo dos convites e das colaborações. As linhas de `purchases` (o dinheiro, duas por venda) ficam intactas e continuam a somar certo:
--            só se perde a marca de que eram de uma colaboração. Apagar `posts.estado` faria as publicações 'retido', 'rascunho' e 'encerrado' passarem a ser PÚBLICAS:
--            por isso confirma primeiro (consulta abaixo) que não há nenhuma, ou apaga-as/repõe-nas antes de correr isto.
-- ATENÇÃO 2: os 8 valores novos do enum notification_tipo (colab_*, incluindo colab_moderacao) NÃO se podem remover do PostgreSQL sem recriar o tipo: ficam, sem uso e inofensivos. NÃO se recomenda recriar o tipo.
-- Cada DROP INDEX CONCURRENTLY corre à parte (fora de transação); o resto vai na transação.
DROP INDEX CONCURRENTLY IF EXISTS purchases_colab_idx;
DROP INDEX CONCURRENTLY IF EXISTS purchases_colab_origem_idx;
BEGIN;
-- Antes de apagar `posts.estado`, confirma que não há publicações retidas, em rascunho ou encerradas que passariam a ser públicas:
--   SELECT id, autor_id, estado FROM posts WHERE estado <> 'publicado';
ALTER TABLE purchases DROP CONSTRAINT IF EXISTS purchases_colab_origem_id_fkey;
ALTER TABLE purchases DROP CONSTRAINT IF EXISTS purchases_colab_id_fkey;
ALTER TABLE purchases DROP COLUMN IF EXISTS colab_origem_id, DROP COLUMN IF EXISTS colab_parceira, DROP COLUMN IF EXISTS colab_id;
DROP TABLE IF EXISTS colaboracoes;
ALTER TABLE posts DROP CONSTRAINT IF EXISTS posts_estado_chk;
ALTER TABLE posts DROP COLUMN IF EXISTS estado;
ALTER TABLE users DROP COLUMN IF EXISTS colab_aceita_convites;
COMMIT;
-- (e, se existir, o interruptor:  DELETE FROM platform_settings WHERE key = 'colab_ativo';)
