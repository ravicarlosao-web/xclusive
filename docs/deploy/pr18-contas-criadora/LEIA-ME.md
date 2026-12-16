# PR 18 — contas «criador» sem aprovação (para rever; nada foi executado)

Antes do PR 18, quem submetia o pedido para ser criadora passava logo a `tipo_conta = 'criador'` (com `verificado = false`). Agora o pedido fica só em `kyc_submissions` (estado `pendente`) e a conta continua `pessoal` até a administração aprovar.

1. `01-listar-contas-criadora-sem-aprovacao.sql` — SELECT (só leitura): contas «criador» sem aprovação (em análise, rejeitado ou sem pedido), com estado do pedido e datas.
2. `02-corrigir-contas-criadora-sem-aprovacao.sql` — proposta de correção: só `users.tipo_conta` das contas do ficheiro 01 passa a `pessoal`; guarda antes o estado numa tabela nova (`pr18_backup_tipo_conta`). Não apaga nada.
3. `03-reverter-contas-criadora-sem-aprovacao.sql` — repõe o estado guardado.

Nunca toca em contas aprovadas, de administração nem na conta oficial (`xclusive`). Quem tem o pedido em análise continua na fila da administração; a aprovação passa a conta a criadora. Ordem: correr o 01, rever, correr o 02; se for preciso desfazer, o 03.
