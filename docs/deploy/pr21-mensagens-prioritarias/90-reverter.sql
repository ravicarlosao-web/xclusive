-- PR 21 — Mensagens prioritárias. REVERSÃO (NADA FOI EXECUTADO). Só depois de o código do PR 21 ter sido retirado (a versão antiga não usa nada disto).
-- ATENÇÃO: apagar as colunas de messages perde a ligação «mensagem ↔ compra» das prioritárias já enviadas; as linhas em purchases (o dinheiro) ficam intactas.
-- Os valores novos dos enums NÃO se podem remover do PostgreSQL sem recriar o tipo: ficam, sem uso e inofensivos (nenhum código antigo os lê). NÃO se recomenda recriar os tipos.
-- Cada DROP INDEX CONCURRENTLY corre à parte (fora de transação); o resto vai na transação.
DROP INDEX CONCURRENTLY IF EXISTS messages_prioritaria_conversa_idx;
DROP INDEX CONCURRENTLY IF EXISTS messages_prioritaria_autor_idx;
DROP INDEX CONCURRENTLY IF EXISTS messages_compra_prioritaria_uq;
BEGIN;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_prioritaria_chk;
ALTER TABLE messages DROP COLUMN IF EXISTS compra_prioritaria_id, DROP COLUMN IF EXISTS valor_prioritaria, DROP COLUMN IF EXISTS prioritaria;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_msg_prioritaria_ativo_preco_chk;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_msg_prioritaria_preco_chk;
ALTER TABLE users DROP COLUMN IF EXISTS preco_mensagem_prioritaria, DROP COLUMN IF EXISTS mensagens_prioritarias_ativo;
COMMIT;
-- (e, se existir, o interruptor:  DELETE FROM platform_settings WHERE key = 'mensagens_prioritarias_ativo';)
