-- PR 18 — PROPOSTA de correção (NÃO foi executada). Rever primeiro com o SELECT do ficheiro 01.
-- Faz as contas «criador» SEM aprovação voltarem a «pessoal» (fã) enquanto o pedido está em análise ou se foi rejeitado/inexistente.
-- Só toca em users.tipo_conta, só nas contas do ficheiro 01 (nunca aprovadas, nunca administração, nunca a conta oficial). Não apaga nada: o pedido (kyc_submissions)
-- fica como está, por isso quem tem o pedido em análise continua na fila da administração e passa a criadora no momento da aprovação.
-- Aditivo e reversível: antes de alterar guarda o estado anterior numa tabela nova (pr18_backup_tipo_conta); o ficheiro 03 repõe-no.
BEGIN;

CREATE TABLE IF NOT EXISTS pr18_backup_tipo_conta (
    user_id          integer     PRIMARY KEY,
    tipo_conta_antes varchar(20) NOT NULL,
    verificado_antes boolean     NOT NULL,
    guardado_em      timestamptz NOT NULL DEFAULT now()
);

WITH alvo AS (
    SELECT u.id, u.tipo_conta::text AS tipo_conta, u.verificado
    FROM users u
    WHERE u.tipo_conta = 'criador'
      AND u.verificado = FALSE
      AND u.role NOT IN ('admin', 'superadmin')
      AND lower(u.username) <> 'xclusive'
      AND lower(u.username) <> lower(coalesce((SELECT p.value ->> 'value' FROM platform_settings p WHERE p.key = 'conta_oficial_username'), ''))
      AND NOT EXISTS (SELECT 1 FROM kyc_submissions a WHERE a.user_id = u.id AND a.status = 'aprovado')
), guardar AS (
    INSERT INTO pr18_backup_tipo_conta (user_id, tipo_conta_antes, verificado_antes)
    SELECT id, tipo_conta, verificado FROM alvo
    ON CONFLICT (user_id) DO NOTHING
    RETURNING user_id
)
UPDATE users u
   SET tipo_conta = 'pessoal'
  FROM alvo
 WHERE u.id = alvo.id
   AND u.tipo_conta = 'criador'
   AND u.verificado = FALSE;

-- Confirmação (deve listar só as contas corrigidas, agora «pessoal»):
SELECT b.user_id, u.username, u.tipo_conta AS tipo_conta_agora, b.tipo_conta_antes
FROM pr18_backup_tipo_conta b JOIN users u ON u.id = b.user_id ORDER BY b.user_id;

COMMIT;
