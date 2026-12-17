-- PR 24 — Regras de acesso às publicações (regra B). PASSO 1: consultas SÓ DE LEITURA para correres ANTES do deploy (NADA FOI EXECUTADO).
-- Podes correr o ficheiro inteiro numa sessão normal (psql -f 01-leitura.sql): só há SELECT. Nada aqui escreve, e a transação é read-only por segurança.
-- Convenção de «subscrição com acesso» (a do código, lib/exclusiveAccess.ts → subscricaoComAcesso): estado 'ativa' sem data de fim (gratuita) ou com fim no futuro,
-- ou estado 'cancelada' ainda dentro do período pago.
BEGIN READ ONLY;

\echo '=== (a) Publicações exclusivas com média FORA da zona privada (paid/) — deviam ser 0 ==='
SELECT count(DISTINCT p.id) AS publicacoes, count(m.id) AS ficheiros, count(DISTINCT p.autor_id) AS criadoras
FROM posts p JOIN post_media m ON m.post_id = p.id
WHERE p.exclusivo AND m.url NOT LIKE 'paid/%';
SELECT u.username, count(DISTINCT p.id) AS publicacoes, count(m.id) AS ficheiros
FROM posts p JOIN post_media m ON m.post_id = p.id JOIN users u ON u.id = p.autor_id
WHERE p.exclusivo AND m.url NOT LIKE 'paid/%'
GROUP BY u.username ORDER BY publicacoes DESC, u.username;

\echo '=== (b) Criadoras com subscrição GRATUITA que têm publicações exclusivas COM preço ==='
SELECT count(DISTINCT u.id) AS criadoras, count(p.id) AS publicacoes_com_preco
FROM users u JOIN posts p ON p.autor_id = u.id AND p.exclusivo AND p.preco_desbloqueio > 0
WHERE u.tipo_subscricao = 'gratuita';
SELECT u.username, count(p.id) AS publicacoes_com_preco,
       (SELECT count(*) FROM subscriptions s WHERE s.criador_id = u.id AND s.estado = 'ativa' AND s.renovacao_em IS NULL) AS subscritores_gratuitos_ativos
FROM users u JOIN posts p ON p.autor_id = u.id AND p.exclusivo AND p.preco_desbloqueio > 0
WHERE u.tipo_subscricao = 'gratuita'
GROUP BY u.id, u.username ORDER BY publicacoes_com_preco DESC, u.username;

\echo '=== (c) Subscrições GRATUITAS ativas em criadoras que JÁ estão «paga» (o passo 02 termina-as) ==='
SELECT count(*) AS subscricoes, count(DISTINCT s.criador_id) AS criadoras, count(DISTINCT s.subscritor_id) AS subscritores
FROM subscriptions s JOIN users u ON u.id = s.criador_id
WHERE s.estado = 'ativa' AND s.renovacao_em IS NULL AND s.plano_id IS NULL AND u.tipo_subscricao = 'paga';
SELECT u.username AS criadora, count(*) AS subscricoes_gratuitas_ativas
FROM subscriptions s JOIN users u ON u.id = s.criador_id
WHERE s.estado = 'ativa' AND s.renovacao_em IS NULL AND s.plano_id IS NULL AND u.tipo_subscricao = 'paga'
GROUP BY u.username ORDER BY subscricoes_gratuitas_ativas DESC, u.username;
-- Linhas «estranhas» que o passo 02 NÃO toca (devem ser 0): ativa sem fim mas com plano, ou com fim mas sem plano.
SELECT count(*) AS ativas_sem_fim_com_plano FROM subscriptions WHERE estado = 'ativa' AND renovacao_em IS NULL AND plano_id IS NOT NULL;

\echo '=== (d) Quantos compradores e subscritores são afetados ==='
-- (d1) Compradores do desbloqueio (não mudam nada: continuam a ter acesso pela compra)
SELECT count(DISTINCT comprador_id) AS compradores, count(*) AS desbloqueios FROM purchases WHERE tipo = 'ppv';
-- (d2) Fãs que HOJE veem publicações COM preço só por terem subscrição com acesso e SEM terem comprado (passam a ficar bloqueados)
WITH com_preco AS (SELECT id, autor_id FROM posts WHERE exclusivo AND preco_desbloqueio > 0 AND retirado_em IS NULL),
     subs AS (
       SELECT s.subscritor_id, s.criador_id, (s.renovacao_em IS NULL AND s.plano_id IS NULL) AS gratuita
       FROM subscriptions s
       WHERE (s.estado = 'ativa' AND (s.renovacao_em IS NULL OR s.renovacao_em > now())) OR (s.estado = 'cancelada' AND s.renovacao_em > now())
     ),
     pares AS (
       SELECT DISTINCT sub.subscritor_id, sub.criador_id, sub.gratuita, cp.id AS post_id
       FROM subs sub JOIN com_preco cp ON cp.autor_id = sub.criador_id
       WHERE NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.comprador_id = sub.subscritor_id AND pu.tipo = 'ppv' AND pu.conteudo_id = cp.id AND pu.vendedor_id = cp.autor_id)
     )
SELECT count(DISTINCT subscritor_id) AS fas_afetados, count(DISTINCT subscritor_id) FILTER (WHERE gratuita) AS com_subscricao_gratuita,
       count(DISTINCT subscritor_id) FILTER (WHERE NOT gratuita) AS com_subscricao_paga, count(DISTINCT criador_id) AS criadoras, count(*) AS pares_fa_publicacao
FROM pares;
-- (d3) Subscritores gratuitos que o passo 02 termina (= (c))
SELECT count(DISTINCT s.subscritor_id) AS subscritores_gratuitos_terminados
FROM subscriptions s JOIN users u ON u.id = s.criador_id
WHERE s.estado = 'ativa' AND s.renovacao_em IS NULL AND s.plano_id IS NULL AND u.tipo_subscricao = 'paga';

\echo '=== (e) Informativo: publicações exclusivas de TEXTO (a legenda deixa de ser enviada a quem não tem acesso) ==='
SELECT count(*) FILTER (WHERE preco_desbloqueio > 0) AS texto_exclusivo_com_preco, count(*) FILTER (WHERE preco_desbloqueio IS NULL OR preco_desbloqueio = 0) AS texto_exclusivo_sem_preco
FROM posts WHERE exclusivo AND tipo::text = 'texto';

ROLLBACK;
