-- PR 24 — REVERSÃO do passo 02 (NADA FOI EXECUTADO). Repõe o estado ANTERIOR das subscrições gratuitas copiadas para `subscricoes_gratuitas_pr24`, mas SÓ das que continuam
-- 'expirada' e sem fim (não toca numa que entretanto tenha sido renovada, cancelada ou substituída por outra). Corre: psql -v ON_ERROR_STOP=1 -f 90-reverter-dados.sql
-- Atenção: repor uma subscrição gratuita só faz sentido se a criadora voltar a ter subscrição «gratuita» OU se quiseres mesmo devolver o acesso aos subscritores de uma criadora «paga».
-- A restrição «uma só subscrição ativa por par» pode impedir a reposição de um par que já tenha outra ativa: essas linhas ficam de fora (ver a contagem final).
BEGIN;
WITH repostas AS (
  UPDATE subscriptions s SET estado = b.estado
  FROM subscricoes_gratuitas_pr24 b
  WHERE s.id = b.id AND s.estado = 'expirada' AND s.renovacao_em IS NULL AND s.plano_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM subscriptions o WHERE o.subscritor_id = s.subscritor_id AND o.criador_id = s.criador_id AND o.estado = 'ativa' AND o.id <> s.id)
  RETURNING s.id
)
SELECT count(*) AS subscricoes_repostas FROM repostas;
SELECT count(*) AS na_tabela_de_apoio FROM subscricoes_gratuitas_pr24;
COMMIT;
-- Depois de confirmares tudo (e só então), a tabela de apoio pode apagar-se:  DROP TABLE subscricoes_gratuitas_pr24;
