-- PR 31 — reversão. Cada comando é independente (fora de transação, como o 01). Não toca em dados: só apaga os índices criados por este PR (os índices que já existiam não são mencionados).
-- DROP INDEX CONCURRENTLY não bloqueia leituras nem escritas. Também serve para apagar um índice INVÁLIDO antes de repetir o 01.
DROP INDEX CONCURRENTLY IF EXISTS posts_autor_publicado_idx;
DROP INDEX CONCURRENTLY IF EXISTS notifications_destinatario_criado_idx;
DROP INDEX CONCURRENTLY IF EXISTS notifications_destinatario_nao_lidas_idx;
DROP INDEX CONCURRENTLY IF EXISTS comments_post_criado_idx;
DROP INDEX CONCURRENTLY IF EXISTS comments_criado_idx;
DROP INDEX CONCURRENTLY IF EXISTS post_media_post_ordem_idx;
DROP INDEX CONCURRENTLY IF EXISTS likes_alvo_idx;
DROP INDEX CONCURRENTLY IF EXISTS likes_tipo_criado_idx;
DROP INDEX CONCURRENTLY IF EXISTS purchases_comprador_criado_idx;
DROP INDEX CONCURRENTLY IF EXISTS follows_seguido_idx;
DROP INDEX CONCURRENTLY IF EXISTS subscriptions_criador_estado_idx;
-- Nos testes locais apareceram também estes dois, criados só para avaliação e REJEITADOS (não fazem parte do PR); em produção não existem:
DROP INDEX CONCURRENTLY IF EXISTS posts_feed_publicado_idx;
