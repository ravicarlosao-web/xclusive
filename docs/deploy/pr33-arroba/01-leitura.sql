-- PR 33 — LEITURA (só SELECT; não altera nada). Para REVER, na Neon, as contas existentes cujo @ ou nome de apresentação conflitem com a lista de nomes reservados,
-- e confirmar o CHECK users_username_minusculas_chk. O PR NÃO altera nem bloqueia nenhuma conta existente: isto serve só para decidires, caso a caso, o que fazer.
-- Corre cada bloco separadamente (cada um acaba em «;»). A lista e o «esqueleto» são os de artifacts/api-server/src/lib/nomesReservados.ts (minúsculas, sem acentos, «rn»→m, «vv»→w, 0→o, 1/i→l,
-- «_» e dígitos nas pontas retirados). Contas de administração aparecem marcadas (podem ter nomes reservados: é permitido).

-- ── 1) Contas cujo @ conflita com a lista (igual a uma palavra reservada pelo esqueleto, ou contém uma marca: xclusive, kursipay, sellorapay) ──
WITH reservados(nome) AS (VALUES
  ('admin'),('administrador'),('administradora'),('administracao'),('xclusive'),('xclusiveao'),('suporte'),('ajuda'),('support'),('help'),('helpdesk'),('atendimento'),
  ('staff'),('oficial'),('official'),('pagamentos'),('pagamento'),('kursipay'),('sellorapay'),('moderacao'),('moderador'),('moderadora'),('moderator'),('equipa'),('team'),
  ('seguranca'),('security'),('verificacao'),('verificado'),('verified'),('sistema'),('system'),('root'),('denuncias'),('legal'),('noreply')),
marcas(nome) AS (VALUES ('xclusive'),('kursipay'),('sellorapay')),
-- base = minúsculas, sem acentos, só [a-z0-9_]
-- esqueleto A = tirar pontas → tirar «_» → normalizar;  B = tirar «_» → normalizar → tirar pontas
rsk AS (
  SELECT nome, base, a, b FROM (
    SELECT nome, base,
      translate(replace(replace(replace(regexp_replace(base, '^[_0-9]+|[_0-9]+$', '', 'g'), '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll') AS a,
      regexp_replace(translate(replace(replace(replace(base, '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll'), '^[_0-9]+|[_0-9]+$', '', 'g') AS b
    FROM (SELECT nome, regexp_replace(translate(lower(nome), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9_]', '', 'g') AS base FROM reservados) x
  ) y),
msk AS (
  SELECT nome, translate(regexp_replace(translate(lower(nome), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9_]', '', 'g'), '01i', 'oll') AS m FROM marcas),
conta AS (
  SELECT u.id, u.username, u.nome_exibicao, u.tipo_conta, u.role, u.ativo, u.encerrada_em, u.banida_em, base,
    translate(replace(replace(replace(regexp_replace(base, '^[_0-9]+|[_0-9]+$', '', 'g'), '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll') AS a,
    regexp_replace(translate(replace(replace(replace(base, '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll'), '^[_0-9]+|[_0-9]+$', '', 'g') AS b
  FROM (SELECT u.*, regexp_replace(translate(lower(u.username), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9_]', '', 'g') AS base FROM users u) u)
SELECT c.id, c.username, c.nome_exibicao, c.tipo_conta, c.role, c.ativo, c.encerrada_em IS NOT NULL AS encerrada, c.banida_em IS NOT NULL AS banida,
       (c.role IN ('admin', 'superadmin')) AS conta_de_administracao,
       (SELECT string_agg(DISTINCT r.nome, ', ') FROM rsk r WHERE r.a = c.a OR r.b = c.b OR r.a = c.b OR r.b = c.a) AS igual_a_reservado,
       (SELECT string_agg(DISTINCT m.nome, ', ') FROM msk m WHERE position(m.m IN c.a) > 0 OR position(m.m IN c.b) > 0) AS contem_marca
FROM conta c
WHERE EXISTS (SELECT 1 FROM rsk r WHERE r.a = c.a OR r.b = c.b OR r.a = c.b OR r.b = c.a)
   OR EXISTS (SELECT 1 FROM msk m WHERE position(m.m IN c.a) > 0 OR position(m.m IN c.b) > 0)
ORDER BY c.role DESC, c.id;

-- ── 2) Contas cujo NOME DE APRESENTAÇÃO tem uma palavra reservada (qualquer palavra do nome) ou um símbolo de selo (✔ ✓ ☑ ✅ 🗸 🗹 √) ──
WITH reservados(nome) AS (VALUES
  ('admin'),('administrador'),('administradora'),('administracao'),('xclusive'),('xclusiveao'),('suporte'),('ajuda'),('support'),('help'),('helpdesk'),('atendimento'),
  ('staff'),('oficial'),('official'),('pagamentos'),('pagamento'),('kursipay'),('sellorapay'),('moderacao'),('moderador'),('moderadora'),('moderator'),('equipa'),('team'),
  ('seguranca'),('security'),('verificacao'),('verificado'),('verified'),('sistema'),('system'),('root'),('denuncias'),('legal'),('noreply')),
marcas(nome) AS (VALUES ('xclusive'),('kursipay'),('sellorapay')),
rsk AS (
  SELECT nome,
    translate(replace(replace(replace(regexp_replace(base, '^[_0-9]+|[_0-9]+$', '', 'g'), '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll') AS a,
    regexp_replace(translate(replace(replace(replace(base, '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll'), '^[_0-9]+|[_0-9]+$', '', 'g') AS b
  FROM (SELECT nome, regexp_replace(translate(lower(nome), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9_]', '', 'g') AS base FROM reservados) x),
msk AS (
  SELECT nome, translate(regexp_replace(translate(lower(nome), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9_]', '', 'g'), '01i', 'oll') AS m FROM marcas),
palavras AS (
  -- cada palavra do nome (separada por qualquer coisa que não seja letra/dígito), com o seu esqueleto
  SELECT u.id, w.palavra,
    translate(replace(replace(replace(regexp_replace(w.palavra, '^[_0-9]+|[_0-9]+$', '', 'g'), '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll') AS a,
    regexp_replace(translate(replace(replace(replace(w.palavra, '_', ''), 'rn', 'm'), 'vv', 'w'), '01i', 'oll'), '^[_0-9]+|[_0-9]+$', '', 'g') AS b
  FROM users u
  CROSS JOIN LATERAL regexp_split_to_table(regexp_replace(translate(lower(u.nome_exibicao), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]+', ' ', 'g'), ' ') AS w(palavra)
  WHERE w.palavra <> ''),
conflitos AS (
  SELECT p.id, string_agg(DISTINCT p.palavra, ', ') AS palavras_em_conflito
  FROM palavras p
  WHERE EXISTS (SELECT 1 FROM rsk r WHERE r.a = p.a OR r.b = p.b OR r.a = p.b OR r.b = p.a)
     OR EXISTS (SELECT 1 FROM msk m WHERE position(m.m IN p.a) > 0 OR position(m.m IN p.b) > 0)
  GROUP BY p.id)
SELECT u.id, u.username, u.nome_exibicao, u.tipo_conta, u.role, u.ativo,
       (u.role IN ('admin', 'superadmin')) AS conta_de_administracao,
       c.palavras_em_conflito,
       (u.nome_exibicao ~ '[✓✔✅☑√🗸🗹]') AS tem_simbolo_de_selo
FROM users u LEFT JOIN conflitos c ON c.id = u.id
WHERE c.id IS NOT NULL OR u.nome_exibicao ~ '[✓✔✅☑√🗸🗹]'
ORDER BY u.role DESC, u.id;

-- ── 3) O CHECK users_username_minusculas_chk existe? (tem de devolver 1 linha) ──
SELECT conname, pg_get_constraintdef(oid) AS definicao, convalidated AS validado
FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_username_minusculas_chk';

-- ── 4) Verificações de apoio (todas têm de dar 0): @ com maiúsculas e @ duplicados sem distinguir maiúsculas ──
SELECT count(*) AS usernames_com_maiusculas FROM users WHERE username <> lower(username);
SELECT count(*) AS usernames_duplicados_sem_maiusculas FROM (SELECT lower(username) FROM users GROUP BY 1 HAVING count(*) > 1) d;
