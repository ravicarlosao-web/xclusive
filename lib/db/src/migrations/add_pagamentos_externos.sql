-- ─────────────────────────────────────────────────────────────────────────────
-- Migration (ADITIVA): pagamentos externos (abstração de «fornecedor de pagamento»; 1.º passo da Sellorapay como segundo fornecedor)
--
-- Cria 2 tabelas NOVAS e vazias:
--   pagamentos_externos  um por carregamento (topup_request_id único): fornecedor, id_externo, método, estado local e do fornecedor, valor bruto/fee/net em CÊNTIMOS INTEIROS, fee_percent,
--                        entidade/referência/validade (Referência Multicaixa), telefone MASCARADO (o completo nunca se guarda), motivo de revisão, datas.
--                        Chave única (fornecedor, id_externo): um pagamento do fornecedor só se liga a UM carregamento (é a garantia de crédito único). Vários id_externo NULL são permitidos.
--   pagamento_eventos    webhooks já processados; chave única (fornecedor, evento_id) para deduplicar repetições.
-- Acrescenta 4 colunas NOVAS e NULAS (sem DEFAULT: não reescrevem a tabela) a topup_requests: fornecedor, taxa_fee, valor_net, taxa_percent (a xclusive absorve a taxa do fornecedor: o utilizador recebe o valor bruto).
-- Os CHECK de topup_requests entram NOT VALID e são validados a seguir (a validação não bloqueia escritas). Todas as linhas existentes ficam com as colunas novas a NULL.
-- NÃO altera nem apaga nada que já exista (as tabelas kursipay_* ficam como estão). O código novo só usa isto nos fornecedores novos; sem fornecedor novo ligado, nada aqui é lido nem escrito.
-- Aplicar ANTES do deploy do código novo (lição do #138; a guarda de migrações do deploy recusa se faltar). Reversão: lib/db/src/migrations-reversao/reverter_pagamentos_externos.sql.
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES): 0 e 0 = as tabelas e as colunas ainda não existem.
SELECT count(*) AS tabelas_ja_existem FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('pagamentos_externos', 'pagamento_eventos');
SELECT count(*) AS colunas_ja_existem FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'topup_requests' AND column_name IN ('fornecedor', 'taxa_fee', 'valor_net', 'taxa_percent');

-- Instrução 1 (aplicar sozinha):
CREATE TABLE IF NOT EXISTS pagamentos_externos (
  id serial PRIMARY KEY,
  fornecedor varchar(20) NOT NULL,
  id_externo varchar(100),
  topup_request_id integer NOT NULL,
  user_id integer NOT NULL,
  metodo varchar(24),
  estado varchar(24) NOT NULL DEFAULT 'a_criar',
  estado_fornecedor varchar(24),
  valor_centimos bigint NOT NULL,
  moeda varchar(3) NOT NULL DEFAULT 'AOA',
  fee_centimos bigint,
  net_centimos bigint,
  fee_percent numeric(5,2),
  entidade varchar(12),
  referencia varchar(24),
  valida_ate timestamp,
  telefone_mascarado varchar(24),
  motivo_revisao varchar(40),
  criado_em timestamp NOT NULL DEFAULT now(),
  atualizado_em timestamp NOT NULL DEFAULT now(),
  pago_em timestamp,
  CONSTRAINT pagamentos_externos_topup_unq UNIQUE (topup_request_id),
  CONSTRAINT pagamentos_externos_fornecedor_id_externo_unq UNIQUE (fornecedor, id_externo),
  CONSTRAINT pagamentos_externos_topup_fk FOREIGN KEY (topup_request_id) REFERENCES topup_requests (id) ON DELETE RESTRICT,
  CONSTRAINT pagamentos_externos_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT pagamentos_externos_fornecedor_chk CHECK (fornecedor IN ('kursipay', 'sellorapay')),
  CONSTRAINT pagamentos_externos_metodo_chk CHECK (metodo IS NULL OR metodo IN ('multicaixa_express', 'reference')),
  CONSTRAINT pagamentos_externos_estado_chk CHECK (estado IN ('a_criar', 'pending', 'completed', 'failed', 'expired', 'revisao')),
  CONSTRAINT pagamentos_externos_estado_fornecedor_chk CHECK (estado_fornecedor IS NULL OR estado_fornecedor IN ('pending', 'completed', 'failed', 'expired')),
  CONSTRAINT pagamentos_externos_valor_chk CHECK (valor_centimos > 0),
  CONSTRAINT pagamentos_externos_fee_chk CHECK (fee_centimos IS NULL OR fee_centimos >= 0),
  CONSTRAINT pagamentos_externos_net_chk CHECK (net_centimos IS NULL OR net_centimos >= 0),
  CONSTRAINT pagamentos_externos_fee_percent_chk CHECK (fee_percent IS NULL OR (fee_percent >= 0 AND fee_percent <= 100)),
  CONSTRAINT pagamentos_externos_revisao_chk CHECK (estado <> 'revisao' OR motivo_revisao IS NOT NULL)
);

-- Instrução 2 (aplicar sozinha):
CREATE INDEX IF NOT EXISTS pagamentos_externos_user_idx ON pagamentos_externos (user_id);

-- Instrução 3 (aplicar sozinha): índice parcial para o varredor de pagamentos por confirmar (PR 2).
CREATE INDEX IF NOT EXISTS pagamentos_externos_pendentes_idx ON pagamentos_externos (fornecedor, atualizado_em) WHERE estado IN ('a_criar', 'pending');

-- Instrução 4 (aplicar sozinha):
CREATE TABLE IF NOT EXISTS pagamento_eventos (
  id serial PRIMARY KEY,
  fornecedor varchar(20) NOT NULL,
  evento_id varchar(100) NOT NULL,
  tipo varchar(40) NOT NULL,
  id_externo varchar(100),
  resultado varchar(40) NOT NULL,
  recebido_em timestamp NOT NULL DEFAULT now(),
  CONSTRAINT pagamento_eventos_fornecedor_evento_unq UNIQUE (fornecedor, evento_id),
  CONSTRAINT pagamento_eventos_fornecedor_chk CHECK (fornecedor IN ('kursipay', 'sellorapay'))
);

-- Instrução 5 (aplicar sozinha): 4 colunas NOVAS e NULAS em topup_requests (só metadados; nenhuma linha é reescrita).
ALTER TABLE topup_requests
  ADD COLUMN IF NOT EXISTS fornecedor varchar(20),
  ADD COLUMN IF NOT EXISTS taxa_fee numeric(12,2),
  ADD COLUMN IF NOT EXISTS valor_net numeric(12,2),
  ADD COLUMN IF NOT EXISTS taxa_percent numeric(5,2);

-- Instrução 6 (aplicar sozinha): CHECK de topup_requests (idempotentes), NOT VALID para não varrer a tabela com bloqueio forte; validam-se na instrução 7.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'topup_requests_fornecedor_chk') THEN
    ALTER TABLE topup_requests ADD CONSTRAINT topup_requests_fornecedor_chk CHECK (fornecedor IS NULL OR fornecedor IN ('kursipay', 'sellorapay')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'topup_requests_taxa_fee_chk') THEN
    ALTER TABLE topup_requests ADD CONSTRAINT topup_requests_taxa_fee_chk CHECK (taxa_fee IS NULL OR taxa_fee >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'topup_requests_valor_net_chk') THEN
    ALTER TABLE topup_requests ADD CONSTRAINT topup_requests_valor_net_chk CHECK (valor_net IS NULL OR valor_net >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'topup_requests_taxa_percent_chk') THEN
    ALTER TABLE topup_requests ADD CONSTRAINT topup_requests_taxa_percent_chk CHECK (taxa_percent IS NULL OR (taxa_percent >= 0 AND taxa_percent <= 100)) NOT VALID;
  END IF;
END $$;

-- Instrução 7 (aplicar sozinha): validação (todas as linhas têm as colunas novas a NULL, por isso passa).
ALTER TABLE topup_requests VALIDATE CONSTRAINT topup_requests_fornecedor_chk;
ALTER TABLE topup_requests VALIDATE CONSTRAINT topup_requests_taxa_fee_chk;
ALTER TABLE topup_requests VALIDATE CONSTRAINT topup_requests_valor_net_chk;
ALTER TABLE topup_requests VALIDATE CONSTRAINT topup_requests_taxa_percent_chk;

-- Instrução 8 (aplicar sozinha): regista-se a si própria (convenção da guarda de migrações).
INSERT INTO schema_migracoes (nome) VALUES ('add_pagamentos_externos.sql') ON CONFLICT DO NOTHING;

-- Verificação (DEPOIS): as 2 tabelas existem e estão vazias; as 4 colunas existem, são nulas e todas as linhas antigas as têm a NULL (0 = nenhuma preenchida).
SELECT (SELECT count(*) FROM pagamentos_externos) AS pagamentos, (SELECT count(*) FROM pagamento_eventos) AS eventos;
SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'topup_requests' AND column_name IN ('fornecedor', 'taxa_fee', 'valor_net', 'taxa_percent') ORDER BY column_name;
SELECT count(*) AS linhas_com_colunas_novas_preenchidas FROM topup_requests WHERE fornecedor IS NOT NULL OR taxa_fee IS NOT NULL OR valor_net IS NOT NULL OR taxa_percent IS NOT NULL;
SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'topup_requests'::regclass AND conname LIKE 'topup_requests_%_chk' ORDER BY conname;
