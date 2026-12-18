-- Fase 2 das imagens — LEITURA (só SELECT; não altera nada). Corre os blocos na Neon (SQL Editor), um de cada vez.
-- Serve para: (1) ver o ESTADO ANTES; (2) conferir o resultado DEPOIS; (3) confirmar que nenhuma coluna com imagens ficou de fora.

-- ── 1) Quantas imagens há por coluna, por zona e por extensão (antes e depois: «jpg/jpeg/png» tem de ir a 0 quando acabar) ──
WITH refs AS (
            SELECT 'users.avatar_url' AS coluna, avatar_url AS v FROM users
  UNION ALL SELECT 'users.capa_url', capa_url FROM users
  UNION ALL SELECT 'post_media.url', url FROM post_media
  UNION ALL SELECT 'stories.media_url', media_url FROM stories
  UNION ALL SELECT 'highlights.capa_url', capa_url FROM highlights
  UNION ALL SELECT 'messages.media_url', media_url FROM messages
  UNION ALL SELECT 'notifications.post_thumbnail', post_thumbnail FROM notifications
  UNION ALL SELECT 'boas_vindas_config.midia_url', midia_url FROM boas_vindas_config
  UNION ALL SELECT 'boas_vindas_envios.midia_url', midia_url FROM boas_vindas_envios)
SELECT coluna,
       CASE WHEN v LIKE 'paid/%' THEN 'privada (paid/)' WHEN v ~ '/users/|^users/' THEN 'publica (users/)' WHEN v ~ '^(kyc|provas)/|/(kyc|provas)/' THEN 'kyc/provas (NUNCA se tocam)' ELSE 'outra/externa' END AS zona,
       lower(coalesce(substring(v from '\.([A-Za-z0-9]+)(\?.*)?$'), '?')) AS extensao,
       count(*) AS referencias
FROM refs WHERE v IS NOT NULL AND v <> ''
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

-- ── 2) O que AINDA falta reprocessar (imagens jpg/jpeg/png nas colunas tratadas; vídeos e GIF não contam). Depois de terminar tem de dar 0 ──
WITH refs AS (
            SELECT 'users.avatar_url' AS coluna, avatar_url AS v FROM users
  UNION ALL SELECT 'users.capa_url', capa_url FROM users
  UNION ALL SELECT 'post_media.url', url FROM post_media
  UNION ALL SELECT 'stories.media_url', media_url FROM stories
  UNION ALL SELECT 'highlights.capa_url', capa_url FROM highlights
  UNION ALL SELECT 'messages.media_url', media_url FROM messages
  UNION ALL SELECT 'notifications.post_thumbnail', post_thumbnail FROM notifications
  UNION ALL SELECT 'boas_vindas_config.midia_url', midia_url FROM boas_vindas_config
  UNION ALL SELECT 'boas_vindas_envios.midia_url', midia_url FROM boas_vindas_envios)
SELECT coluna, count(*) AS por_reprocessar
FROM refs WHERE v ~* '\.(jpe?g|png)(\?.*)?$' AND v !~ '^(kyc|provas)/|/(kyc|provas)/'
GROUP BY 1 ORDER BY 1;

-- ── 3) Conferir uma chave ANTIGA do CSV (substitui o valor): tem de dar 0 em todas as colunas depois de aplicar. Para o ANTES, tem de dar ≥ 1 ──
--    (Cola aqui a coluna «chave_antiga» do ficheiro reprocessar-imagens-mapa.csv, ex.: users/5/media/xxxxxxxx-....jpg)
WITH k(chave) AS (VALUES ('users/0/media/exemplo.jpg'))
SELECT k.chave,
  (SELECT count(*) FROM users u WHERE u.avatar_url LIKE '%' || k.chave OR u.capa_url LIKE '%' || k.chave) AS users,
  (SELECT count(*) FROM post_media p WHERE p.url LIKE '%' || k.chave) AS post_media,
  (SELECT count(*) FROM stories s WHERE s.media_url LIKE '%' || k.chave) AS stories,
  (SELECT count(*) FROM highlights h WHERE h.capa_url LIKE '%' || k.chave) AS highlights,
  (SELECT count(*) FROM messages m WHERE m.media_url LIKE '%' || k.chave) AS messages,
  (SELECT count(*) FROM notifications n WHERE n.post_thumbnail LIKE '%' || k.chave) AS notifications,
  (SELECT count(*) FROM boas_vindas_config b WHERE b.midia_url LIKE '%' || k.chave) + (SELECT count(*) FROM boas_vindas_envios e WHERE e.midia_url LIKE '%' || k.chave) AS boas_vindas,
  (SELECT count(*) FROM reports r WHERE r.alvo_snapshot::text LIKE '%' || k.chave || '%') AS denuncias_provas_guardadas,
  (SELECT count(*) FROM menor_cases c WHERE c.acessos_preservados::text LIKE '%' || k.chave || '%') AS casos_menores
FROM k;

-- ── 4) Alguma coluna de texto/JSON com nome de «imagem» que o script NÃO trata? (confirmar que nenhuma guarda imagens; as de KYC e as chaves de idempotência são esperadas) ──
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'json')
  AND column_name ~* '(url|key|chave|media|midia|thumb|capa|avatar|banner|foto|imagem|snapshot|preservad|cover|logo|image|path|ficheiro|file)'
ORDER BY 1, 2;

-- ── 5) Pesquisa GERAL (todas as colunas de texto/JSON de todas as tabelas) por valores que parecem ficheiros nossos (users/… ou paid/…). Pode demorar; é só leitura.
--    Se aparecer uma coluna que não está no bloco 1, avisa antes de aplicar. (As colunas de KYC e as provas guardadas aparecem de propósito e não se tocam.)
SELECT c.table_name, c.column_name,
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I where %I::text ~ %L', c.table_schema, c.table_name, c.column_name, '(^|/)(users|paid)/[0-9]+/'), false, true, '')))[1]::text::int AS linhas
FROM information_schema.columns c
JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
WHERE c.table_schema = 'public' AND c.data_type IN ('text', 'character varying', 'jsonb', 'json')
ORDER BY 3 DESC NULLS LAST, 1, 2;
