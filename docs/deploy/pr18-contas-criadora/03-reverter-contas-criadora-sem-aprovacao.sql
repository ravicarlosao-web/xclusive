-- PR 18 — REVERSÃO da correção do ficheiro 02 (NÃO foi executada). Repõe tipo_conta e verificado tal como estavam, a partir de pr18_backup_tipo_conta.
-- Só repõe contas que continuam «pessoal» e sem aprovação (se entretanto alguma foi aprovada pela administração, fica como está: já é criadora). Não apaga a tabela de cópia.
BEGIN;

UPDATE users u
   SET tipo_conta = b.tipo_conta_antes::tipo_conta,
       verificado = b.verificado_antes
  FROM pr18_backup_tipo_conta b
 WHERE u.id = b.user_id
   AND u.tipo_conta = 'pessoal'
   AND u.verificado = FALSE
   AND NOT EXISTS (SELECT 1 FROM kyc_submissions a WHERE a.user_id = u.id AND a.status = 'aprovado');

SELECT b.user_id, u.username, u.tipo_conta AS tipo_conta_agora, b.tipo_conta_antes
FROM pr18_backup_tipo_conta b JOIN users u ON u.id = b.user_id ORDER BY b.user_id;

COMMIT;
