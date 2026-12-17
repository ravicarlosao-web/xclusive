-- PR 24 — Regras de acesso às publicações (regra B). PASSO 2: termina as subscrições GRATUITAS ativas de criadoras que JÁ estão «paga» (NADA FOI EXECUTADO).
-- Corre SÓ depois de reveres o resultado do 01-leitura.sql. Corre o ficheiro inteiro de uma vez (já tem BEGIN/COMMIT e para ao primeiro erro): psql -v ON_ERROR_STOP=1 -f 02-dados.sql
-- O que faz: copia as linhas a alterar para a tabela de apoio `subscricoes_gratuitas_pr24` (para a reversão) e passa-as a estado 'expirada' (o mesmo que o código novo faz quando
-- uma criadora muda para «paga»). Só toca na tabela `subscriptions`: NENHUMA linha de purchases, saldo ou ganhos. Sem notificações. Sem valores de enum novos.
-- Antes de gravar, o próprio ficheiro verifica que o dinheiro não mexeu (soma de saldos e ganhos e nº de linhas de purchases iguais antes e depois) e que só alterou o que devia.
BEGIN;

-- Fotografia do dinheiro ANTES (tabela temporária, desaparece no fim da sessão)
CREATE TEMP TABLE _antes ON COMMIT DROP AS
  SELECT (SELECT coalesce(sum(saldo), 0) FROM users) AS saldos, (SELECT coalesce(sum(ganhos), 0) FROM users) AS ganhos,
         (SELECT count(*) FROM purchases) AS n_purchases, (SELECT coalesce(sum(valor), 0) FROM purchases) AS soma_purchases,
         (SELECT count(*) FROM subscriptions) AS n_subs;

-- Tabela de apoio (cópia completa das linhas que vão mudar). Não é apagada: serve a reversão.
CREATE TABLE IF NOT EXISTS subscricoes_gratuitas_pr24 AS TABLE subscriptions WITH NO DATA;
ALTER TABLE subscricoes_gratuitas_pr24 ADD COLUMN IF NOT EXISTS copiada_em timestamp NOT NULL DEFAULT now();

INSERT INTO subscricoes_gratuitas_pr24 (id, subscritor_id, criador_id, plano_id, estado, inicio_em, renovacao_em, criado_em)
SELECT s.id, s.subscritor_id, s.criador_id, s.plano_id, s.estado, s.inicio_em, s.renovacao_em, s.criado_em
FROM subscriptions s JOIN users u ON u.id = s.criador_id
WHERE s.estado = 'ativa' AND s.renovacao_em IS NULL AND s.plano_id IS NULL AND u.tipo_subscricao = 'paga'
  AND NOT EXISTS (SELECT 1 FROM subscricoes_gratuitas_pr24 b WHERE b.id = s.id);

-- A alteração: só as linhas copiadas, só `estado`
WITH alteradas AS (
  UPDATE subscriptions s SET estado = 'expirada'
  FROM users u
  WHERE u.id = s.criador_id AND s.estado = 'ativa' AND s.renovacao_em IS NULL AND s.plano_id IS NULL AND u.tipo_subscricao = 'paga'
    AND EXISTS (SELECT 1 FROM subscricoes_gratuitas_pr24 b WHERE b.id = s.id)
  RETURNING s.id
)
SELECT count(*) AS subscricoes_terminadas FROM alteradas;

-- Verificações (qualquer falha desfaz tudo)
DO $$
DECLARE a record; d record; n_apoio int; n_ativas_ainda int;
BEGIN
  SELECT * INTO a FROM _antes;
  SELECT (SELECT coalesce(sum(saldo), 0) FROM users) AS saldos, (SELECT coalesce(sum(ganhos), 0) FROM users) AS ganhos,
         (SELECT count(*) FROM purchases) AS n_purchases, (SELECT coalesce(sum(valor), 0) FROM purchases) AS soma_purchases,
         (SELECT count(*) FROM subscriptions) AS n_subs INTO d;
  IF a.saldos <> d.saldos OR a.ganhos <> d.ganhos OR a.n_purchases <> d.n_purchases OR a.soma_purchases <> d.soma_purchases OR a.n_subs <> d.n_subs THEN
    RAISE EXCEPTION 'O dinheiro ou o nº de linhas mudou: abortado (nada gravado).';
  END IF;
  SELECT count(*) INTO n_apoio FROM subscricoes_gratuitas_pr24;
  IF n_apoio <> (SELECT count(*) FROM subscriptions s WHERE s.id IN (SELECT id FROM subscricoes_gratuitas_pr24) AND s.estado = 'expirada') THEN
    RAISE EXCEPTION 'A tabela de apoio não bate com as linhas alteradas: abortado.';
  END IF;
  SELECT count(*) INTO n_ativas_ainda FROM subscriptions s JOIN users u ON u.id = s.criador_id
   WHERE s.estado = 'ativa' AND s.renovacao_em IS NULL AND s.plano_id IS NULL AND u.tipo_subscricao = 'paga';
  IF n_ativas_ainda <> 0 THEN RAISE EXCEPTION 'Ficaram subscrições gratuitas ativas em criadoras «paga»: abortado.'; END IF;
  RAISE NOTICE 'Ok: % subscrição(ões) terminada(s); saldos, ganhos e purchases intactos.', n_apoio;
END $$;

COMMIT;
