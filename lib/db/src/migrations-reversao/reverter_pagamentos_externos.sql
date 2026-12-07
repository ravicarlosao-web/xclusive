-- ─────────────────────────────────────────────────────────────────────────────
-- REVERSÃO de add_pagamentos_externos.sql: apaga as 2 tabelas novas e as 4 colunas novas de topup_requests (com os seus CHECK).
-- ATENÇÃO: se já houve carregamentos pelos fornecedores novos (Sellorapay), perdem-se o REGISTO do pagamento externo, os eventos de webhook e os campos fee, net e fee_percent
-- (os carregamentos em topup_requests, o saldo e a auditoria ficam como estão). A reconciliação com o fornecedor deixa de ter com que comparar.
-- Antes: desliga o fornecedor novo (definição pagamentos_fornecedor_ativo) e confirma que não há pagamentos por confirmar (a_criar ou pending).
-- Não toca nas tabelas kursipay_* nem em nada mais.
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES; só informação; não falha se as tabelas ou colunas já não existirem, para a reversão poder repetir-se): quantas linhas vão ser apagadas e quantos pagamentos ainda estão por confirmar.
SELECT
  CASE WHEN to_regclass('public.pagamentos_externos') IS NULL THEN 0 ELSE (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM pagamentos_externos', false, true, '')))[1]::text::int END AS pagamentos,
  CASE WHEN to_regclass('public.pagamentos_externos') IS NULL THEN 0 ELSE (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM pagamentos_externos WHERE estado IN (''a_criar'', ''pending'')', false, true, '')))[1]::text::int END AS por_confirmar,
  CASE WHEN to_regclass('public.pagamento_eventos') IS NULL THEN 0 ELSE (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM pagamento_eventos', false, true, '')))[1]::text::int END AS eventos,
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'topup_requests' AND column_name = 'taxa_fee')
       THEN (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM topup_requests WHERE fornecedor IS NOT NULL OR taxa_fee IS NOT NULL OR valor_net IS NOT NULL OR taxa_percent IS NOT NULL', false, true, '')))[1]::text::int ELSE 0 END AS carregamentos_com_taxa;

-- Instrução 1 (aplicar sozinha):
DROP TABLE IF EXISTS pagamento_eventos;

-- Instrução 2 (aplicar sozinha):
DROP TABLE IF EXISTS pagamentos_externos;

-- Instrução 3 (aplicar sozinha): os CHECK saem primeiro (as colunas, ao saírem, também os levariam; assim a ordem é explícita).
ALTER TABLE topup_requests
  DROP CONSTRAINT IF EXISTS topup_requests_fornecedor_chk,
  DROP CONSTRAINT IF EXISTS topup_requests_taxa_fee_chk,
  DROP CONSTRAINT IF EXISTS topup_requests_valor_net_chk,
  DROP CONSTRAINT IF EXISTS topup_requests_taxa_percent_chk;

-- Instrução 4 (aplicar sozinha):
ALTER TABLE topup_requests
  DROP COLUMN IF EXISTS fornecedor,
  DROP COLUMN IF EXISTS taxa_fee,
  DROP COLUMN IF EXISTS valor_net,
  DROP COLUMN IF EXISTS taxa_percent;

-- Instrução 5 (aplicar sozinha): tira o registo da migração (para a guarda voltar a exigi-la se for reaplicada).
DELETE FROM schema_migracoes WHERE nome = 'add_pagamentos_externos.sql';

-- Verificação (DEPOIS): 0 e 0 = as tabelas e as colunas já não existem.
SELECT count(*) AS tabelas_ainda_existem FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('pagamentos_externos', 'pagamento_eventos');
SELECT count(*) AS colunas_ainda_existem FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'topup_requests' AND column_name IN ('fornecedor', 'taxa_fee', 'valor_net', 'taxa_percent');
