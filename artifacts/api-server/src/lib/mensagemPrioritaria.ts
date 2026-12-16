import { and, eq, sql } from "drizzle-orm";
import { db, platformSettingsTable, usersTable, purchasesTable, messagesTable, notificationsTable, auditLogTable } from "@workspace/db";
import { getCommissionRate } from "./commission";
import { comissaoEmCentimos, formatarKz, GORJETA_MENSAGEM, GorjetaErro } from "./gorjetaMensagem";
import { jsonCanonico, sha256Hex } from "./hashCanonico";
import { permissaoMensagem, TEXTO_BLOQUEASTE } from "./permissaoMensagem";

/**
 * PR 21 — Mensagens prioritárias (pay-to-read). Uma criadora VERIFICADA liga a funcionalidade e define um preço; quem NÃO pode escrever-lhe de graça (regra «quem pode
 * escrever» dela) paga para enviar UMA mensagem de texto prioritária, que fica como pedido pendente na conversa. Quando a criadora responde pela primeira vez, a conversa
 * abre (a regra de permissaoMensagem já deixa responder a quem recebeu uma mensagem da criadora na conversa) e o fã escreve de graça. Sem reembolso.
 *
 * O DINHEIRO é o das gorjetas em conversas (lib/gorjetaMensagem.ts): mesma comissão (getCommissionRate), mesmo arredondamento (comissaoEmCentimos), mesmos limites de valor
 * (GORJETA_MENSAGEM.MIN_KZ/MAX_KZ), mesmo bloqueio ordenado das duas linhas, mesmo débito condicional e crédito dos ganhos líquidos. Aqui só se acrescenta a regra de produto.
 *
 * Interruptor global: platform_settings.mensagens_prioritarias_ativo = {"value": true}. Ausente ou diferente de true = DESLIGADO (as rotas novas respondem 403 e nada muda).
 */
export const CHAVE_INTERRUPTOR = "mensagens_prioritarias_ativo";

/** Limites num sítio único (alterar aqui). Preço: os MESMOS mínimo e máximo das gorjetas. */
export const MENSAGEM_PRIORITARIA = {
  PRECO_MIN_KZ: GORJETA_MENSAGEM.MIN_KZ,
  PRECO_MAX_KZ: GORJETA_MENSAGEM.MAX_KZ,
  TEXTO_MAX: 500,
  /** No máximo N mensagens prioritárias por remetente nas últimas JANELA_HORAS (conta as já enviadas, qualquer criadora). */
  LIMITE_DIARIO: 20,
  JANELA_HORAS: 24,
} as const;

export const ACAO_AUDITORIA = "mensagem_prioritaria";
const ROLES_ADMIN = ["admin", "superadmin"];

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Q = Tx | typeof db;

/** O interruptor global está ligado? (lê o valor a cada pedido: ligar/desligar tem efeito imediato, em todos os processos). */
export async function funcionalidadeAtiva(q: Q = db): Promise<boolean> {
  const [r] = await q.select({ value: platformSettingsTable.value }).from(platformSettingsTable).where(eq(platformSettingsTable.key, CHAVE_INTERRUPTOR)).limit(1);
  const v = r?.value;
  return v !== null && typeof v === "object" && !Array.isArray(v) && (v as { value?: unknown }).value === true;
}

export const ERRO_DESLIGADA = () => new GorjetaErro("As mensagens prioritárias não estão disponíveis.", 403, "funcionalidade_desligada");

/** Preço válido: inteiro de Kz entre o mínimo e o máximo das gorjetas. Devolve a mensagem de erro ou null. */
export function erroDePreco(v: unknown): string | null {
  if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) return "O preço tem de ser um número inteiro de Kz.";
  if (v < MENSAGEM_PRIORITARIA.PRECO_MIN_KZ) return `O preço mínimo é ${formatarKz(MENSAGEM_PRIORITARIA.PRECO_MIN_KZ)} Kz.`;
  if (v > MENSAGEM_PRIORITARIA.PRECO_MAX_KZ) return `O preço máximo é ${formatarKz(MENSAGEM_PRIORITARIA.PRECO_MAX_KZ)} Kz.`;
  return null;
}

const centParaDecimal = (c: number): string => (c / 100).toFixed(2);

export interface PrioritariaPedido {
  remetenteId: number;
  destinatarioId: number;
  /** Texto já aparado (1 a TEXTO_MAX caracteres). */
  texto: string;
  /** O preço que o remetente viu; se a criadora o mudou entretanto, recusa-se (nunca se cobra outro valor). */
  valor: number;
  chave: string;
  /** Para a auditoria. */
  ip?: string | null;
}

/**
 * Envia a mensagem prioritária numa ÚNICA transação (tudo ou nada: nunca há mensagem sem cobrança nem cobrança sem mensagem):
 *  1. bloqueia as DUAS linhas (remetente e criadora) por id crescente: serializa pedidos do mesmo remetente (duplo clique, 2 processos) e evita deadlock;
 *  2. idempotência (sob o lock, antes de qualquer validação de estado): a mesma (remetente, chave) devolve a mensagem original (criada=false); outro pedido com a chave → 409;
 *  3. valida tudo sob lock: interruptor, criadora (criador + verificada + ativa + opção ligada), remetente ativo, sem contas de administração, não é a própria,
 *     bloqueio (nos dois sentidos, sem revelar), NÃO elegível para escrever de graça, sem prioritária pendente, limite diário, preço igual ao atual;
 *  4. comissão (sem taxa → CommissionNotConfiguredError ANTES de qualquer débito), débito condicional do saldo, crédito líquido nos ganhos;
 *  5. purchases (tipo 'mensagem_prioritaria', valor/comissão/taxa), conversa (cria-se se ainda não existe), mensagem marcada, notificação e auditoria antes/depois.
 */
export async function enviarMensagemPrioritaria(p: PrioritariaPedido) {
  const pedidoHash = sha256Hex(jsonCanonico({ tipo: "mensagem_prioritaria", destinatario: p.destinatarioId, valor: p.valor, texto: p.texto }));
  if (p.remetenteId === p.destinatarioId) throw new GorjetaErro("Não podes enviar uma mensagem prioritária a ti próprio.", 400, "propria_conta");
  return db.transaction(async (tx) => {
    // 1. Bloqueio ordenado das duas linhas
    const linhas = await tx.execute(sql`SELECT id FROM users WHERE id IN (${p.remetenteId}, ${p.destinatarioId}) ORDER BY id FOR UPDATE`);
    if (linhas.rows.length !== 2) throw new GorjetaErro("Utilizador não encontrado.", 404);

    // 2. Idempotência
    const [anterior] = await tx.select({ m: messagesTable, compra: purchasesTable }).from(purchasesTable)
      .innerJoin(messagesTable, eq(messagesTable.compraPrioritariaId, purchasesTable.id))
      .where(and(eq(purchasesTable.compradorId, p.remetenteId), eq(purchasesTable.chaveIdempotencia, p.chave)));
    if (anterior) {
      if (anterior.compra.pedidoHash !== pedidoHash) throw new GorjetaErro("Esta chave já foi usada com outro pedido.", 409, "chave_reutilizada");
      return { criada: false as const, mensagem: anterior.m, conversationId: anterior.m.conversationId, valor: Number(anterior.compra.valor) };
    }
    // A chave pode ter sido usada por um pedido de outro tipo (gorjeta…): também é um conflito, nunca uma cobrança nova com a mesma chave.
    const [outro] = await tx.select({ id: purchasesTable.id }).from(purchasesTable).where(and(eq(purchasesTable.compradorId, p.remetenteId), eq(purchasesTable.chaveIdempotencia, p.chave))).limit(1);
    if (outro) throw new GorjetaErro("Esta chave já foi usada com outro pedido.", 409, "chave_reutilizada");

    // 3. Validação sob lock
    if (!(await funcionalidadeAtiva(tx))) throw ERRO_DESLIGADA();
    const dados = (await tx.execute(sql`
      SELECT s.ativo AS s_ativo, s.role AS s_role, s.saldo::float AS s_saldo, s.ganhos::float AS s_ganhos,
             r.ativo AS r_ativo, r.role AS r_role, r.tipo_conta AS r_tipo, r.verificado AS r_verificado, r.username AS r_username,
             r.mensagens_prioritarias_ativo AS r_ligado, r.preco_mensagem_prioritaria::float AS r_preco, r.ganhos::float AS r_ganhos,
             s.username AS s_username
      FROM users s, users r WHERE s.id = ${p.remetenteId} AND r.id = ${p.destinatarioId}`)).rows[0] as Record<string, unknown> | undefined;
    if (!dados) throw new GorjetaErro("Utilizador não encontrado.", 404);
    if (p.remetenteId === p.destinatarioId) throw new GorjetaErro("Não podes enviar uma mensagem prioritária a ti próprio.", 400, "propria_conta");
    if (ROLES_ADMIN.includes(String(dados.s_role)) || ROLES_ADMIN.includes(String(dados.r_role))) throw new GorjetaErro("Esta operação não está disponível para esta conta.", 403, "conta_nao_permitida");
    if (!dados.s_ativo) throw new GorjetaErro("A tua conta não permite esta operação.", 403, "conta_inativa");
    // Criadora sem a funcionalidade (não é criadora, não verificada, inativa, opção desligada ou sem preço): igual a «não disponível», sem revelar mais
    if (dados.r_tipo !== "criador" || !dados.r_verificado || !dados.r_ativo || !dados.r_ligado || dados.r_preco === null) {
      throw new GorjetaErro("Esta criadora não tem mensagens prioritárias.", 403, "indisponivel");
    }
    // Conversa existente (sem a criar ainda) e prioritária pendente: enviada por este remetente e sem NENHUMA mensagem da criadora depois dela
    const conv = (await tx.execute(sql`
      SELECT c.id FROM conversations c
      JOIN conversation_participants a ON a.conversation_id = c.id AND a.utilizador_id = ${p.remetenteId}
      JOIN conversation_participants b ON b.conversation_id = c.id AND b.utilizador_id = ${p.destinatarioId}
      WHERE c.tipo = 'privada' ORDER BY c.id LIMIT 1`)).rows[0] as { id: number } | undefined;
    // Bloqueio (os dois sentidos) e regra: a MESMA função das mensagens privadas
    const perm = await permissaoMensagem(p.remetenteId, { destinatarioId: p.destinatarioId, conversationId: conv?.id ?? null }, tx);
    if (perm.estado === "fui_bloqueado") throw new GorjetaErro("Utilizador não encontrado.", 404);   // não se revela o bloqueio
    if (perm.estado === "bloqueaste") throw new GorjetaErro(TEXTO_BLOQUEASTE, 403, "bloqueaste");
    if (perm.pode) throw new GorjetaErro("Já podes escrever a esta criadora sem pagar.", 409, "pode_escrever_gratis");
    if (Number(dados.r_preco) !== p.valor) throw new GorjetaErro("O preço desta criadora mudou. Confirma o novo valor.", 409, "preco_mudou", { preco: Number(dados.r_preco) });

    if (conv) {
      const pendente = (await tx.execute(sql`SELECT 1 FROM messages m WHERE m.conversation_id = ${conv.id} AND m.prioritaria AND m.autor_id = ${p.remetenteId}
        AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.conversation_id = m.conversation_id AND r.autor_id = ${p.destinatarioId} AND r.id > m.id) LIMIT 1`)).rows.length > 0;
      if (pendente) throw new GorjetaErro("Já tens uma mensagem prioritária pendente para esta criadora. Aguarda a resposta.", 409, "prioritaria_pendente");
    }
    const [{ n }] = (await tx.execute(sql`SELECT count(*)::int AS n FROM messages WHERE autor_id = ${p.remetenteId} AND prioritaria AND criado_em > now() - (${MENSAGEM_PRIORITARIA.JANELA_HORAS} * interval '1 hour')`)).rows as { n: number }[];
    if (n >= MENSAGEM_PRIORITARIA.LIMITE_DIARIO) {
      throw new GorjetaErro(`Atingiste o limite diário de mensagens prioritárias (${MENSAGEM_PRIORITARIA.LIMITE_DIARIO} em ${MENSAGEM_PRIORITARIA.JANELA_HORAS} horas). Tenta novamente mais tarde.`, 429, "limite_diario");
    }

    // 4. Comissão (lança CommissionNotConfiguredError ANTES de qualquer débito), débito condicional e crédito líquido
    const taxa = await getCommissionRate(tx, p.destinatarioId);
    const { comissaoCent, criadorCent } = comissaoEmCentimos(p.valor, taxa);
    const debitado = await tx.update(usersTable).set({ saldo: sql`${usersTable.saldo} - ${p.valor}` })
      .where(and(eq(usersTable.id, p.remetenteId), sql`${usersTable.saldo} >= ${p.valor}`)).returning({ saldo: usersTable.saldo });
    if (debitado.length === 0) throw new GorjetaErro("Saldo insuficiente para enviar esta mensagem prioritária.", 402, "saldo_insuficiente");
    const [credito] = await tx.update(usersTable).set({ ganhos: sql`${usersTable.ganhos} + ${centParaDecimal(criadorCent)}::numeric` })
      .where(eq(usersTable.id, p.destinatarioId)).returning({ ganhos: usersTable.ganhos });

    // 5. Ledger, conversa, mensagem, notificação e auditoria (antes/depois)
    const [compra] = await tx.insert(purchasesTable).values({
      compradorId: p.remetenteId, vendedorId: p.destinatarioId, tipo: "mensagem_prioritaria",
      valor: String(p.valor), comissao: centParaDecimal(comissaoCent), taxaComissao: String(taxa),
      conteudoId: null, descricao: "Mensagem prioritária", chaveIdempotencia: p.chave, pedidoHash,
    }).returning({ id: purchasesTable.id });
    let conversationId = conv?.id;
    if (conversationId === undefined) {
      const c = (await tx.execute(sql`INSERT INTO conversations (tipo) VALUES ('privada') RETURNING id`)).rows[0] as { id: number };
      conversationId = c.id;
      await tx.execute(sql`INSERT INTO conversation_participants (conversation_id, utilizador_id) VALUES (${conversationId}, ${p.remetenteId}), (${conversationId}, ${p.destinatarioId})`);
    }
    const [mensagem] = await tx.insert(messagesTable).values({
      conversationId, autorId: p.remetenteId, tipo: "texto", conteudo: p.texto, mediaUrl: null,
      prioritaria: true, valorPrioritaria: String(p.valor), compraPrioritariaId: compra.id,
    }).returning();
    await tx.insert(notificationsTable).values({
      destinatarioId: p.destinatarioId, tipo: "mensagem_prioritaria", atorId: p.remetenteId, alvoId: conversationId,
      mensagem: `Mensagem prioritária de @${String(dados.s_username)}`,
    });
    // Auditoria na MESMA transação (se falhar, tudo se desfaz). O «admin_id» do audit_log é aqui o autor da ação (o remetente).
    await tx.insert(auditLogTable).values({
      adminId: p.remetenteId, action: ACAO_AUDITORIA, targetType: "message", targetId: mensagem.id, ipAddress: p.ip ?? null,
      details: {
        conversa: conversationId, compra: compra.id, remetente: p.remetenteId, criadora: p.destinatarioId, valor: p.valor, comissao: comissaoCent / 100, liquido: criadorCent / 100, taxa,
        before: { saldoRemetente: Number(dados.s_saldo), ganhosCriadora: Number(dados.r_ganhos) },
        after: { saldoRemetente: Number(debitado[0].saldo), ganhosCriadora: Number(credito.ganhos) },
      },
    });
    return { criada: true as const, mensagem, conversationId, valor: p.valor };
  });
}

/** Estado de cada mensagem prioritária pedida: 'respondida' se o outro participante escreveu depois dela, senão 'pendente'. (Deduzido: nada a gravar nem a manter.) */
export async function estadoDasPrioritarias(ids: number[], q: Q = db): Promise<Map<number, "pendente" | "respondida">> {
  const m = new Map<number, "pendente" | "respondida">();
  if (ids.length === 0) return m;
  const r = await q.execute(sql`SELECT m.id, EXISTS (SELECT 1 FROM messages r WHERE r.conversation_id = m.conversation_id AND r.autor_id <> m.autor_id AND r.id > m.id) AS respondida
    FROM messages m WHERE m.id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) AND m.prioritaria`);
  for (const l of r.rows as { id: number; respondida: boolean }[]) m.set(l.id, l.respondida ? "respondida" : "pendente");
  return m;
}
