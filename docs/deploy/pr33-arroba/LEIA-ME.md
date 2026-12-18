# PR 33 — Endurecer o @ (nomes reservados, nome de apresentação, maiúsculas)

**Nada foi executado em nenhuma base de dados.** O PR não tem migrações. O único ficheiro SQL (`01-leitura.sql`) é só de leitura.

## Decisões de produto (fixas)
- **O @ é imutável e NUNCA se liberta.** Contas encerradas, banidas ou apagadas continuam a ocupar o @: não existe mudança de @, e nenhum fluxo apaga a linha do utilizador (a coluna é única e as compras/subscrições têm `ON DELETE RESTRICT`). Qualquer futuro «apagamento de contas» tem de **manter** o @ (anonimizar, nunca apagar a linha nem reutilizar o @).
- **Contas existentes não são alteradas nem bloqueadas** por este PR. As novas regras só valem para contas novas e para nomes de apresentação **alterados**.

## O que muda
1. **Nomes reservados** (`artifacts/api-server/src/lib/nomesReservados.ts`): lista fixa, comparada pelo «esqueleto» e **só contra a lista** (nunca contra outros utilizadores). Valida no registo normal (`routes/auth.ts`) e na conclusão do registo com Google (`routes/authGoogle.ts`). Resposta: `409`, `codigo: username_em_uso` e «Este nome de utilizador não está disponível» (não revela a lista). A criação de administradores (`routes/admin.ts`) continua a aceitar estes nomes e devolve um `aviso`.
2. **Nome de apresentação:** no registo e na edição do perfil (`PATCH /users/me`), **só quando o nome muda** e só para quem não é administrador, recusa palavras da lista **curta** de falsificação (ver abaixo; pelo esqueleto, cada palavra do nome e o nome todo sem separadores) e símbolos de selo (✔ ✓ ☑ ✅ e variantes 🗸 🗹 √). Resposta: `400`, `codigo: nome_indisponivel`, «Este nome não está disponível. Escolhe outro.». Guardar o perfil com o nome que já tinha **nunca** é recusado. No registo com Google, se o nome que vem da Google tiver uma palavra da lista curta ou um selo, a conta fica com o @ como nome de apresentação.
3. **Maiúsculas:** `GET /users/:username/subscription-plan` (`routes/creator.ts`) e `GET /users/:username/gorjetas` (`routes/gorjeta.ts`) passam o @ a minúsculas, como as outras rotas de perfil.

## Esqueleto
Minúsculas e sem acentos; «rn»→m, «vv»→w, 0→o, 1→l, i→l; tira-se «_» (em qualquer sítio) e dígitos **nas pontas**, antes e depois de normalizar os parecidos (assim «admin01», «_admin_», «ad_min», «adm1n», «0fficial» e «ADMIN» dão todos uma palavra reservada). Dois @ que se pareçam entre si mas **não** estejam na lista (ex.: «ana_» e «ana») continuam a poder coexistir.

## Lista final de nomes reservados
`admin, administrador, administradora, administracao, xclusive, xclusiveao, suporte, ajuda, support, help, helpdesk, atendimento, staff, oficial, official, pagamentos, pagamento, kursipay, sellorapay, moderacao, moderador, moderadora, moderator, equipa, team, seguranca, security, verificacao, verificado, verified, sistema, system, root, denuncias, legal, noreply`
Mais as **marcas** `xclusive`, `kursipay` e `sellorapay`: um nome que as **contenha** (ex.: «xclusive_suporte», «kursipayoficial») também é recusado. (Isto vai um pouco além do pedido; para tirar, basta esvaziar `MARCAS`.)

## Lista curta para o nome de apresentação
O nome de apresentação (registo, edição do perfil, Google) usa uma lista **mais curta**, só com palavras de falsificação:
`admin, administrador, administradora, administracao, xclusive, xclusiveao, suporte, support, oficial, official, staff, moderacao, moderador, moderadora, moderator, kursipay, sellorapay, pagamentos, verificacao, verificado, verified`
(mais as marcas acima e os símbolos de selo). Palavras genéricas como `team, help, helpdesk, ajuda, atendimento, equipa, sistema, system, root, legal, noreply, security, seguranca, denuncias` **não** bloqueiam o nome de apresentação («Ana Team» e «Legal Beauty» passam), mas continuam reservadas para o @. «Xclusive Suporte» e «A d m i n» continuam recusados. O resto não muda: só quando o nome muda, só para quem não é administrador.

## Rever as contas existentes
`01-leitura.sql` (só SELECT): (1) contas cujo @ conflita com a lista; (2) contas cujo nome de apresentação tem uma palavra da lista curta ou um símbolo de selo (a leitura SQL não faz a verificação «nome todo sem separadores» do servidor: é uma aproximação por palavras); (3) confirma que existe o CHECK `users_username_minusculas_chk`; (4) @ com maiúsculas e @ duplicados sem distinguir maiúsculas (têm de dar 0). Corre os blocos na Neon e envia-me o resultado se quiseres decidir caso a caso.

## Fora deste PR
Mudar o @ de contas, índice novo sobre `lower(username)`, unicidade por esqueleto entre utilizadores, guardar a conta oficial por id, apagamento de contas.
