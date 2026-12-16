-- PR 18 — SÓ LEITURA (SELECT). Não altera nada.
-- Lista as contas que estão como tipo_conta = 'criador' SEM aprovação registada: o pedido ainda em análise, rejeitado, ou sem pedido nenhum.
-- (Antes do PR 18, quem submetia o pedido passava logo a 'criador' com verificado = false.) Nunca inclui contas aprovadas (verificado = true ou submissão aprovada),
-- contas de administração nem a conta oficial (username «xclusive» ou o valor de platform_settings.conta_oficial_username).
SELECT u.id,
       u.username,
       u.tipo_conta,
       u.verificado,
       u.criado_em                                    AS conta_criada_em,
       k.status                                       AS estado_do_pedido,        -- pendente | rejeitado | (vazio = sem pedido)
       k.submetido_em                                 AS pedido_submetido_em,
       k.revisto_em                                   AS pedido_revisto_em,
       CASE WHEN k.status = 'pendente'  THEN 'em_analise'
            WHEN k.status = 'rejeitado' THEN 'rejeitado'
            ELSE 'sem_pedido' END                     AS situacao
FROM users u
LEFT JOIN LATERAL (
    SELECT s.status, s.submetido_em, s.revisto_em
    FROM kyc_submissions s
    WHERE s.user_id = u.id
    ORDER BY s.submetido_em DESC, s.id DESC
    LIMIT 1
) k ON TRUE
WHERE u.tipo_conta = 'criador'
  AND u.verificado = FALSE
  AND u.role NOT IN ('admin', 'superadmin')
  AND lower(u.username) <> 'xclusive'
  AND lower(u.username) <> lower(coalesce((SELECT p.value ->> 'value' FROM platform_settings p WHERE p.key = 'conta_oficial_username'), ''))
  AND NOT EXISTS (SELECT 1 FROM kyc_submissions a WHERE a.user_id = u.id AND a.status = 'aprovado')
ORDER BY u.id;
