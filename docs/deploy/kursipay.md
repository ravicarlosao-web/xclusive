# kursiPay — carregamento automático de saldo (SANDBOX)

Estado: **só sandbox**. Nada de `kp_live_` até cumprir o **portão de produção** (fim deste documento).
Só há entradas de dinheiro: o código nunca chama endpoints de reembolso.

## Como funciona (resumo)
1. No pop-up «Método de Pagamento» o utilizador escolhe: **Multicaixa Express** ou **Pagamento por Referência** (cobrança DIRETA, sem sair do site; só se `kursipay_direto_ativo` estiver ligada) ou **Pagar online** (checkout hospedado da kursiPay, para PayPay e outros; abre noutra página; **só aparece com a chave `kursipay_hospedado_ativo` ligada, por defeito está DESLIGADO**).
2. **Express**: `POST /wallet/topup/kursipay/express {valor, telefone}` envia o telemóvel à kursiPay (`payer.phone`, sempre `wait: false`); o utilizador aprova na app Multicaixa Express. **Referência**: `POST /wallet/topup/kursipay/referencia {valor}` devolve entidade, referência, valor e prazo (guardados em `kursipay_pagamentos`). O ecrã consulta `GET /wallet/topup/kursipay/:id/estado` (só o dono) de 3 em 3 s durante ~90 s (no Express para aí e mostra «Ainda pendente» com «Verificar agora»; na Referência e no hospedado continua a 15 s enquanto o ecrã estiver aberto). **Nunca se credita pela resposta da criação**: só pelo webhook.
3. A kursiPay chama `POST /api/webhooks/kursipay` (assinatura HMAC-SHA256, corpo cru). Cada evento é deduplicado pelo id; o `payment.paid` é **confirmado por GET** à kursiPay e comparado com o nosso pedido (valor, moeda, referência, ambiente); só então o saldo é creditado, uma única vez, com auditoria antes/depois e a notificação existente.
4. Divergências, pedidos desconhecidos e contas inativas **não creditam**: ficam em revisão manual com alerta aos administradores. `payment.refunded` nunca mexe no saldo (alerta os superadmins).

## Ordem do deploy (respeitar)
1. **Migrações na Neon ANTES do deploy** (por esta ordem; idempotentes; registam-se em `schema_migracoes`): `lib/db/src/migrations/add_kursipay.sql` e `lib/db/src/migrations/add_kursipay_direto.sql` (6 colunas novas em `kursipay_pagamentos`: `modo`, `metodo`, `entidade`, `referencia`, `valida_ate`, `telefone_mascarado`). O código novo falha ao ler o estado dos pedidos sem a segunda. Reversão da segunda: `lib/db/src/migrations-reversao/reverter_kursipay_direto.sql`. Reversão: `lib/db/src/migrations-reversao/reverter_kursipay.sql` (só se não houver pagamentos; apaga as duas tabelas).
2. Variáveis no `.env` da API (nunca em commits, tickets ou logs; **não colar o valor em lado nenhum**):
   - `KURSIPAY_SECRET_KEY` — chave secreta de teste (`kp_test_…`; nunca a pública `kp_test_pk_…`).
   - `KURSIPAY_WEBHOOK_SECRET` — segredo do endpoint (`whsec_…`).
   - Opcional `KURSIPAY_API_BASE` (só para testes; a API oficial é o valor por defeito).
   Sem estas variáveis a API arranca na mesma, regista um aviso (só com os **nomes**) e as rotas da kursiPay respondem 503.
3. Deploy normal da API e do site público (front: só `TopUpModal.tsx`). Com as chaves `kursipay_direto_ativo` e `kursipay_hospedado_ativo` ausentes, o pop-up não mostra nenhuma opção kursiPay (os cartões «Multicaixa Express» e «Referência» ficam «Brevemente», como antes da kursiPay).
4. No painel de TESTE da kursiPay, criar o endpoint de webhook para `https://xclusive.ao/api/webhooks/kursipay` com os eventos `payment.paid`, `payment.failed`, `payment.expired`, `payment.refunded`. Guardar o `whsec_…` mostrado na criação em `KURSIPAY_WEBHOOK_SECRET` e reiniciar a API.
5. Conta de teste dedicada: acrescentar o id dessa conta à lista e só depois ligar a chave:
   ```sql
   -- ids das contas autorizadas a testar em sandbox (JSON: {"value": [ids]})
   INSERT INTO platform_settings (key, value) VALUES ('kursipay_sandbox_utilizadores', '{"value": [<ID_DA_CONTA_DE_TESTE>]}')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
   INSERT INTO platform_settings (key, value) VALUES ('topup_kursipay_ativo', '{"value": true}')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
   ```
   Opcional: `kursipay_valor_max` (por defeito 100 000 Kz; mínimo = o do carregamento manual, 500 Kz).
6. Fazer um pagamento de teste na conta dedicada, confirmar o crédito (saldo, auditoria `kursipay_creditado` com `sandbox: true`, notificação) e correr a reconciliação (abaixo).
7. **Zerar o saldo de teste no fim**: ajuste de saldo pelo painel (auditado), nunca por SQL. O dinheiro de sandbox não é dinheiro real.

## Checkout hospedado («Pagar online»): chave própria, desligado por defeito
- **Chave `kursipay_hospedado_ativo`** (ausente = desligada). Desligada: o pop-up **não mostra «Pagar online»** e `POST /wallet/topup/kursipay` responde 403 `metodo_indisponivel` **sem chamar a kursiPay** (sem criar pedido). `GET /wallet/topup/kursipay/config` devolve `hospedado: false`.
- **A cobrança direta NÃO depende dela**: usa só `topup_kursipay_ativo` + `kursipay_direto_ativo` + a lista do sandbox. Ligar/desligar uma não altera a outra.
- Os pagamentos hospedados já criados continuam a ser processados pelo webhook (com a chave desligada ou ligada); a reconciliação cobre os dois modos.
- Para voltar a ligar o hospedado:
  ```sql
  INSERT INTO platform_settings (key, value) VALUES ('kursipay_hospedado_ativo', '{"value": true}')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  ```
  Para desligar: apagar a linha ou pôr `false`.

## Pagamentos pagos mas não creditados, criação ambígua e cancelar pedido (PR 12)
- **Criação ambígua.** Se a resposta à criação não chega (tempo limite — 15 s no checkout hospedado, **30 s na criação direta** (PR 14) —, falha de rede, 5xx, **409** ou uma resposta 2xx ilegível), o pedido **não falha**: fica «em verificação» (`kursipay_pagamentos.estado = 'em_verificacao'`, carregamento `processando`) e o utilizador vê «Estamos a confirmar o teu pedido com a kursiPay…» (HTTP 202). A criação faz **uma só tentativa** (antes repetia com a mesma `Idempotency-Key` e, com o primeiro pedido ainda a correr na kursiPay, recebia 409). Só as respostas definitivas (400/403/422/429…) são falhas.
  Resolve-se por: `payment.created` e `payment.paid` (ligando o id pela referência `XCL-…`, depois de o GET confirmar valor, moeda, referência e ambiente), pela consulta do admin e pelo **varredor da kursiPay** (`lib/kursipayVarredor.ts`, ~60 s): procura o pagamento pela nossa referência, liga o id e aplica o estado; se a kursiPay não tiver nada passados 10 min, fecha localmente (sem crédito).
- **Pagamento tardio.** Um `payment.paid` confirmado por GET (mesmo id ou, sem id gravado, a mesma referência; moeda AOA; mesmo valor; ambiente do servidor) credita **uma vez** em qualquer estado local não creditado (em curso, rejeitado/falhado/cancelado/expirado, em revisão). Valor, moeda, referência, ambiente ou id diferentes → **não credita**: «em revisão» com o motivo na auditoria (`kursipay_revisao`).
- **«A rever» no admin (Pagamentos).** Também para a kursiPay: consulta a kursiPay (por id, ou pela referência), compara e, só para superadmin e com justificação (≥ 10 caracteres), **Creditar** (reconfirma por GET, uma só vez) ou **Rejeitar** (decisão final: o pagamento fica `rejeitado_admin` e nunca mais é creditado sozinho).
- **Cancelar pedido** (hospedado e direto): `POST /wallet/topup/kursipay/:id/cancelar`, cancelamento **local** (a kursiPay não tem cancelamento), só o dono, só enquanto pendente. Se a kursiPay confirmar depois, credita uma vez. `GET /wallet/topup/kursipay/config` devolve o pedido pendente (`pendente`) para o modal o mostrar ao reabrir.
- **Prazos/limites.** Os pedidos pendentes só contam para a quota de 3 e para o «pedido igual» enquanto recentes (25 h) e não cancelados; passado o prazo do checkout o varredor fecha-os localmente (continuam creditáveis se forem pagos depois).
- Sem migração: o motivo da revisão vive na auditoria (ação `kursipay_revisao`). Proposta separada (não aplicada): coluna `kursipay_pagamentos.motivo_revisao varchar(40)` para o admin ler o motivo sem consultar a auditoria.

## Latência da criação direta: limite de 30 s e texto de espera (PR 14)

- **Medido em produção (9 dez):** a chamada de criação demora **~15,2 s no Express** e **~11,4 s na Referência**. A kursiPay cria o pagamento em **~3,4 s**, mas só responde ao HTTP muito depois. Com o limite antigo (15 s) o Express era cortado todas as vezes e caía no caminho «criação ambígua» (202 «em verificação», PR 12), que resolve bem mas não é o caso normal.
- **Novo limite: 30 s, só na criação DIRETA** (`POST /payments` com Express ou Referência), constante `TEMPO_LIMITE_CRIACAO_DIRETA_MS` em `lib/kursipay.ts`. Fica **15 s** (`TEMPO_LIMITE_MS`) nas leituras, na confirmação por GET, na listagem e na criação do checkout hospedado. A criação continua a fazer **uma só tentativa**, com a mesma `Idempotency-Key`; para lá de 30 s, ou com erro de rede, segue o caminho seguro do PR 12 (202 «em verificação»; resolve-se por webhook, consulta e varredor). O varredor só mexe em pedidos sem id depois de `KURSIPAY_T_LIGAR_S` (120 s por omissão), por isso nunca atropela uma criação em curso.
- **Tem de ser menor que os limites a montante.** No repositório: o servidor Express aceita 40 min por pedido (`index.ts`) e o fetch da kursiPay no `TopUpModal` não tem limite próprio (só a Sellorapay tem 45 s). **Verificar no servidor:** o `proxy_read_timeout` do `location ^~ /api/` do Nginx (não está no repositório; o valor por omissão do Nginx é 60 s e basta; um valor mais baixo que 30 s cortaria a criação antes da kursiPay responder). O mesmo para qualquer CDN ou balanceador à frente.
- **Ecrã:** durante a criação (do clique até à resposta) o modal mostra um indicador de atividade e um texto: Express — «A contactar a Multicaixa Express… pode demorar até 30 segundos. Podes receber a notificação na app durante este tempo. Mantém esta janela aberta.»; Referência — «A gerar a tua referência… pode demorar até 30 segundos. Mantém esta janela aberta.». Os botões ficam desativados e há uma trava contra o duplo clique (um só pedido à kursiPay).
## Pop-up «Carregar Carteira» só com os métodos diretos; a transferência manual como rede de segurança (PR 13)

- O pop-up mostra **só «Multicaixa Express» e «Pagamento por Referência»** quando o servidor tem pelo menos um método direto utilizável para a conta (kursiPay com `kursipay_direto_ativo` ligada, Sellorapay com Express e/ou Referência, ou a AppyPay antiga). A decisão vem de `GET /api/wallet/topup/config` (`metodosDiretosDisponiveis` e `metodosDiretos`, calculados no servidor a partir das definições e dos métodos do fornecedor): nada é fixo no ecrã.
- **«Transferência Manual» sai do pop-up** enquanto houver métodos diretos. **Rede de segurança:** a transferência volta, com o aviso «O pagamento direto está temporariamente indisponível. Podes carregar por transferência.», quando se verifica **qualquer** destes gatilhos:
  1. `GET /wallet/topup/config` diz `metodosDiretosDisponiveis: false` (cobrança direta desligada, conta fora da lista, fornecedor sem métodos);
  2. a **criação do pagamento direto** (Express ou Referência, kursiPay ou Sellorapay) responde **403 `metodo_indisponivel`**;
  3. a criação direta responde **503 `servico_indisponivel`** (fornecedor sem configuração);
  4. a criação direta responde **503 `pagamento_direto_indisponivel`** (a kursiPay recusou a cobrança direta: `forbidden`);
  5. a criação direta responde **503 `pagamento_online_indisponivel`** (`production_disabled` ou `forbidden` do checkout).
  Os gatilhos 2 a 5 só valem na criação do pagamento direto (não no «Pagar online»). **Não** trazem a transferência de volta: 422 (dados ou limite), 429 (muitos pedidos), 502 (falha passageira), 409, 400 nem o 202 «em verificação». Se a leitura da configuração falhar (ou vier de uma versão antiga), a transferência fica visível, sem aviso.
- **«Pagar online» (hospedado e cartão embutido)** continua atrás das chaves `kursipay_hospedado_ativo` / `kursipay_hospedado_embutido` (ausentes = não aparece). Para o ligar de novo, ver a secção «Checkout hospedado» (INSERT em `platform_settings`).
- **Sem transferência no pop-up, o valor mínimo é o do fornecedor** (Sellorapay: o do servidor, 2 000 Kz por omissão; kursiPay: 500 Kz); sem métodos diretos o mínimo continua a ser o da transferência (500 Kz).
- **Nada mais muda:** o servidor continua a aceitar `POST /wallet/topup` (pedidos e clientes antigos), a fila de comprovativos do admin e as linhas «Carregamento por transferência» do histórico ficam como estão; crédito, webhooks, varredor e Sellorapay não foram tocados.

## Checkout hospedado dentro de um cartão (iframe): chave `kursipay_hospedado_embutido`
- **Chave `kursipay_hospedado_embutido`** (ausente = desligada). Só tem efeito com o hospedado já ligado (`kursipay_hospedado_ativo`). Desligada: «Pagar online» abre a página da kursiPay à parte, exatamente como antes. `GET /wallet/topup/kursipay/config` devolve `embutido: true|false`.
- Ligada: «Pagar online» abre um cartão (ecrã inteiro abaixo de 640 px) com o checkout num iframe, com «Abrir noutra página» sempre visível (e a dica «Não carrega?» passados 8 s). O ecrã consulta `GET /wallet/topup/kursipay/:id/estado` de 3 em 3 s; quando está `pago` fecha o cartão, mostra o sucesso e atualiza o saldo. **O saldo continua a ser creditado SÓ pelo webhook confirmado**: as mensagens do iframe só antecipam a consulta de estado.
- Fechar o cartão sem pagar NÃO cancela o pedido: fica «pendente» com «Continuar pagamento».
- **«Voltar à loja»**: o checkout vai carregar o nosso site dentro do iframe. Qualquer página nossa carregada dentro de um iframe da própria xclusive mostra só «Pagamento recebido · Podes fechar esta janela.» e avisa o pai por `postMessage` (mesma origem). No painel da kursiPay, o URL de retorno da loja deve ser `https://<site>/pagamento/retorno`.
- Ligar / desligar:
  ```sql
  INSERT INTO platform_settings (key, value) VALUES ('kursipay_hospedado_embutido', '{"value": true}')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  ```
  Desligar: apagar a linha ou pôr `false`.
- **Cabeçalhos (Nginx, a rever e aplicar à mão)**: ver o relatório do PR 11. Em resumo, o site tem de poder ser incorporado POR ELE PRÓPRIO (`X-Frame-Options: SAMEORIGIN` / `frame-ancestors 'self'`) e, se houver CSP com `frame-src`, esta tem de incluir `https://kursipay.com https://www.kursipay.com https://pay.kursipay.com`. Verificar com `curl -sI https://<site>/pagamento/retorno | grep -i -E 'x-frame-options|content-security-policy'` e, depois de alterar, `nginx -t`.

## Cobrança direta: chave, ativação, limites e privacidade
- **Chave própria `kursipay_direto_ativo`** (ausente = desligada, em sandbox **e em produção**; não confundir com `topup_metodos_automaticos_ativos`, que é da AppyPay). A cobrança direta exige TAMBÉM `topup_kursipay_ativo` e, em sandbox, a conta na lista `kursipay_sandbox_utilizadores`. Para ligar na conta de teste:
  ```sql
  INSERT INTO platform_settings (key, value) VALUES ('kursipay_direto_ativo', '{"value": true}')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  ```
  Para desligar: apagar a linha ou pôr `false`. Só bloqueia a CRIAÇÃO; o webhook processa sempre os pagamentos existentes.
- **Limites de abuso** (em memória no processo da API; reiniciar a API repõe-nos): **5 pagamentos diretos por hora por utilizador** e, por telefone, um **intervalo mínimo de 60 s** (variável opcional `KURSIPAY_COOLDOWN_TELEFONE_S`, 1 a 3600) e **3 pedidos por hora**. O telefone só entra aí como um HMAC irreversível com uma chave que só existe na memória do processo. Recusas respondem 429 com `Retry-After` e ficam no log com `codigo: kursipay_limite_direto` e o motivo (`utilizador_hora`, `telefone_cooldown` ou `telefone_hora`), sem telefone. Se a API passar a correr em vários processos, estes limites passam a ser por processo.
- **Sandbox:** a cobrança direta funciona em todas as contas de teste aprovadas. Telefones de teste: `+244 900 000 002` (recusado), `+244 900 000 003` (sem resposta); qualquer outro é aprovado.
- **Produção:** a kursiPay ativa a cobrança direta **conta a conta**; é preciso pedir a ativação ao suporte. Sem ela a API responde `403 forbidden`: fica no log (`kursipay_criacao_falhou`, `motivo: forbidden`, `httpKursipay: 403`) e o utilizador vê «O pagamento direto ainda não está disponível. Usa a transferência bancária.». A kursiPay pode **desativar a cobrança direta automaticamente** em contas com muitas recusas ou muitos telefones diferentes sem pagamentos: o sintoma é este mesmo 403.
- **Telemóvel do comprador (dado pessoal):** só é enviado à kursiPay no pedido Express. **O número completo nunca é guardado nem registado** (nem em base de dados, auditoria, notificações nem logs): só se guarda a versão MASCARADA que a kursiPay devolve (`telefone_mascarado`, ex. «+244 9•• ••• 789»; se vier com 9 ou mais dígitos, não se guarda nada). Isto tem de constar da Política de Privacidade antes de produção (ver portão).
- A kursiPay só admite **um pedido Express à espera por telemóvel**: um segundo pedido recebe `409 conflict` («Já tens um pedido pendente no telemóvel…»).
- Pedidos que ficam em `a_criar` mais de 5 minutos fecham-se sozinhos, sem crédito, quando a mesma conta cria um novo pedido. Um `payment.paid` num registo sem id da kursiPay gravado vai para revisão manual (`revisao_sem_id_registado`) com alerta aos admins.

## Reconciliação (só leitura)
`reconciliar-kursipay` cobre os dois modos (`direto` e `hospedado`): cada linha dos relatórios leva `[modo/método]` e o resumo conta os pagamentos pagos por modo.
```
pnpm --filter @workspace/scripts exec tsx reconciliar-kursipay.mjs [--de AAAA-MM-DD] [--ate AAAA-MM-DD] [--json]
pnpm --filter @workspace/scripts exec tsx reconciliar-saldos.mjs
```
`reconciliar-kursipay` compara os pagamentos pagos na kursiPay com os nossos créditos (pagos sem crédito, créditos sem pagamento, valores divergentes); saída 1 se houver desvios. Nunca imprime chaves. `reconciliar-saldos` continua a dar zero desvios depois de créditos kursiPay (o método `kursipay` conta como pagamento automático).

## Reverter / desligar
- **Desligar já**: `UPDATE`/`DELETE` da chave `topup_kursipay_ativo` (ausente = desligada). Só bloqueia a **criação**; o webhook continua a processar pagamentos já existentes.
- **Rollback completo**: chave desligada + redeploy da versão anterior. As tabelas ficam (inofensivas); a reversão SQL só se for mesmo necessário.
- Eventos para investigar: tabela `kursipay_eventos` (coluna `resultado`) e pedidos em `revisao_manual`.

## PORTÃO DE PRODUÇÃO — não usar `kp_live_` sem TODAS estas condições
1. Política de Privacidade atualizada pelo advogado (tratamento por um processador de pagamentos externo, **incluindo o envio do número de telemóvel** no Multicaixa Express).
2. Verificação de conta kursiPay **aprovada**.
3. Reconciliação **limpa** (sem desvios) em sandbox.
4. Primeiro pagamento real de **valor baixo**, acompanhado e reconciliado.
5. **Cobrança direta ativada na conta de produção** pelo suporte da kursiPay (sem isso os métodos respondem «ainda não está disponível»).
