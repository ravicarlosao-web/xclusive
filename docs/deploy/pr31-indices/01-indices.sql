-- PR 31 — Índices das tabelas quentes (auditoria de lançamento, item C1).
-- Cada comando é INDEPENDENTE e idempotente (IF NOT EXISTS). CREATE INDEX CONCURRENTLY NÃO pode correr dentro de uma transação: corre UM comando de cada vez, no psql (sem BEGIN),
-- ou o ficheiro inteiro com `psql "$DATABASE_URL" -f 01-indices.sql` (o psql executa cada comando em autocommit). Não bloqueia leituras nem escritas. Ver LEIA-ME.md.
-- Nada aqui altera dados nem colunas. Nenhum índice é redundante com os que já existem (ver a tabela do PASSO 0 no LEIA-ME).

-- ── posts ─────────────────────────────────────────────────────────────────────────────────────────
-- Publicações de um autor ou de um conjunto de autores (separador «A seguir», sugestões, perfil) e as CONTAGENS de publicações (Painel Criador, perfil, /users/me):
-- WHERE autor_id [= … | IN (…)] AND estado = 'publicado'. Parcial só em 'publicado' (retidas e rascunhos ficam fora do índice).
-- NOTA: NÃO se cria aqui um índice global (criado_em DESC, id DESC) para o feed: foi medido e REJEITADO (ver LEIA-ME, «Índices avaliados e rejeitados»).
CREATE INDEX CONCURRENTLY IF NOT EXISTS posts_autor_publicado_idx ON posts (autor_id) WHERE estado = 'publicado';

-- (Os índices por «destinatário/publicação/comprador + data» são crescentes: o Postgres percorre-os ao contrário para ORDER BY criado_em DESC, com o mesmo custo. Medido: «Index Scan Backward».)

-- ── notifications ───────────────────────────────────────────────────────────────────────────────
-- GET /notifications (lista): WHERE destinatario_id = … ORDER BY criado_em DESC LIMIT 20 OFFSET …
CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_destinatario_criado_idx ON notifications (destinatario_id, criado_em);

-- GET /notifications/unread-count (sondado de 30 em 30 s por cada utilizador ligado) e «marcar tudo como lido»: WHERE destinatario_id = … AND lida = false. Parcial: só as não lidas (poucas).
CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_destinatario_nao_lidas_idx ON notifications (destinatario_id) WHERE lida = false;

-- ── comments ────────────────────────────────────────────────────────────────────────────────────
-- Comentários de uma publicação (WHERE post_id = … ORDER BY criado_em DESC LIMIT 30) e as contagens por publicação nos feeds e perfis (WHERE post_id IN (…) GROUP BY post_id).
CREATE INDEX CONCURRENTLY IF NOT EXISTS comments_post_criado_idx ON comments (post_id, criado_em);

-- Janela de 72 h das pontuações «Em alta» / «Para ti» (comentários visíveis dos últimos 3 dias, agrupados por publicação): WHERE criado_em > … AND retirado_em IS NULL.
CREATE INDEX CONCURRENTLY IF NOT EXISTS comments_criado_idx ON comments (criado_em) WHERE retirado_em IS NULL;

-- ── post_media ──────────────────────────────────────────────────────────────────────────────────
-- Os ficheiros das publicações de cada página de feed/perfil (WHERE post_id IN (…) ORDER BY ordem).
CREATE INDEX CONCURRENTLY IF NOT EXISTS post_media_post_ordem_idx ON post_media (post_id, ordem);

-- ── likes ───────────────────────────────────────────────────────────────────────────────────────
-- Gostos por publicação (contagem em cada página de feed/perfil e no detalhe; apagar os gostos de uma publicação retirada): WHERE alvo_tipo = 'post' AND alvo_id IN (…).
-- O likes_unique (utilizador_id, alvo_tipo, alvo_id) NÃO serve: começa por utilizador_id.
CREATE INDEX CONCURRENTLY IF NOT EXISTS likes_alvo_idx ON likes (alvo_tipo, alvo_id);

-- Janela de 72 h das pontuações «Em alta» / «Para ti» (gostos dos últimos 3 dias em publicações): WHERE alvo_tipo = 'post' AND criado_em > ….
CREATE INDEX CONCURRENTLY IF NOT EXISTS likes_tipo_criado_idx ON likes (alvo_tipo, criado_em);

-- ── purchases ───────────────────────────────────────────────────────────────────────────────────
-- Carteira («Histórico»), desbloqueios já pagos (cada publicação exclusiva do feed), colecção «Comprado»: WHERE comprador_id = … [AND tipo = 'ppv'] ORDER BY criado_em DESC.
-- O purchases_comprador_chave_uq é PARCIAL (só chave_idempotencia IS NOT NULL) e não serve estas consultas.
CREATE INDEX CONCURRENTLY IF NOT EXISTS purchases_comprador_criado_idx ON purchases (comprador_id, criado_em);

-- ── follows ─────────────────────────────────────────────────────────────────────────────────────
-- Contagem de seguidores (cada perfil, /auth/me e o login) e «quem me segue»: WHERE seguido_id = …. O follows_unique (seguidor_id, seguido_id) só serve «quem eu sigo».
CREATE INDEX CONCURRENTLY IF NOT EXISTS follows_seguido_idx ON follows (seguido_id, seguidor_id);

-- ── subscriptions ───────────────────────────────────────────────────────────────────────────────
-- Painel Criador (subscritores, receita do mês, acesso): WHERE criador_id = … AND estado …. Os índices existentes começam por subscritor_id.
CREATE INDEX CONCURRENTLY IF NOT EXISTS subscriptions_criador_estado_idx ON subscriptions (criador_id, estado);
