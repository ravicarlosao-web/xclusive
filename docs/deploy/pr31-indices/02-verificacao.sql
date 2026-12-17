-- PR 31 — verificação (SÓ LEITURA). Correr DEPOIS de 01-indices.sql: tem de devolver 11 linhas, todas com existe = true e valido = true (indisvalid = false na pg_index).
-- Um índice em falta aparece com existe = false; um índice INVÁLIDO (CREATE INDEX CONCURRENTLY interrompido) aparece com valido = false: ver o LEIA-ME («Se um índice ficar inválido»).
WITH esperados(nome, tabela) AS (VALUES
  ('posts_autor_publicado_idx', 'posts'),
  ('notifications_destinatario_criado_idx', 'notifications'),
  ('notifications_destinatario_nao_lidas_idx', 'notifications'),
  ('comments_post_criado_idx', 'comments'),
  ('comments_criado_idx', 'comments'),
  ('post_media_post_ordem_idx', 'post_media'),
  ('likes_alvo_idx', 'likes'),
  ('likes_tipo_criado_idx', 'likes'),
  ('purchases_comprador_criado_idx', 'purchases'),
  ('follows_seguido_idx', 'follows'),
  ('subscriptions_criador_estado_idx', 'subscriptions'))
SELECT e.nome, e.tabela,
       (i.indexrelid IS NOT NULL) AS existe,
       COALESCE(i.indisvalid, false) AS valido,
       COALESCE(i.indisready, false) AS pronto,
       pg_size_pretty(pg_relation_size(c.oid)) AS tamanho
FROM esperados e
LEFT JOIN pg_class c ON c.relname = e.nome AND c.relkind = 'i' AND c.relnamespace = 'public'::regnamespace
LEFT JOIN pg_index i ON i.indexrelid = c.oid
ORDER BY e.tabela, e.nome;

-- Resumo numa linha (1 = tudo bem): devolve true só se os 11 existem e estão válidos.
SELECT count(*) FILTER (WHERE i.indisvalid AND i.indisready) = 11 AS tudo_certo
FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN (
  'posts_autor_publicado_idx','notifications_destinatario_criado_idx','notifications_destinatario_nao_lidas_idx','comments_post_criado_idx','comments_criado_idx',
  'post_media_post_ordem_idx','likes_alvo_idx','likes_tipo_criado_idx','purchases_comprador_criado_idx','follows_seguido_idx','subscriptions_criador_estado_idx');

-- Índices INVÁLIDOS no esquema (para limpar antes de repetir o 01): não deve devolver linhas.
SELECT c.relname AS indice_invalido FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid AND c.relnamespace = 'public'::regnamespace;
