import { Router } from "express";
import { idEContaAdmin } from "../lib/contasPublicas";
import { db, purchasesTable, usersTable, postsTable, notificationsTable } from "@workspace/db";
import { formatarKz } from "../lib/gorjetaMensagem";
import { eq, and, sql, desc } from "drizzle-orm";
import { z } from "zod/v4";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { validate } from "../lib/validate";
import { lerVisualizador, bloqueadoMais18 } from "../lib/conteudoMais18";
import { postVisivel } from "../lib/takedown";
import { getCommissionRate, CommissionNotConfiguredError } from "../lib/commission";
import { bloquearUtilizadores, comissaoParaCobranca } from "../lib/bloqueioSaldo";
import { bloqueadoEntre } from "../lib/permissaoMensagem";
import { bloquearColabAtiva, colabAtivaDoPost, compraDoComprador, postAindaPublicado, registarVendaColab } from "../lib/colab";
import { ChaveReutilizadaError, chaveOpcional, compraParaResposta, foiViolacaoDaChave, hashPedidoGorjeta, lerCompraPorChave } from "../lib/idempotenciaGorjeta";

const router = Router();

/** Erros de pagamento lançados dentro de transações — capturados no handler externo. */
class PaymentError extends Error {
  constructor(msg: string, public readonly httpStatus: number) {
    super(msg);
    this.name = "PaymentError";
  }
}

const gorjetaSchema = z.object({
  valor: z
    .number({ error: "Valor deve ser um número" })
    .positive("Valor deve ser positivo")
    .finite()
    .max(10_000_000, "Valor demasiado elevado"),
  /** Chave de idempotência (opcional): a mesma chave devolve a gorjeta original sem nova cobrança. */
  chave: chaveOpcional,
});

/**
 * POST /api/posts/:postId/gorjeta
 * Body: { valor: number }
 *
 * Debita o saldo do remetente e credita os ganhos do criador dentro da mesma
 * transação atómica. Um SELECT … FOR UPDATE no remetente garante que pedidos
 * simultâneos do mesmo utilizador são serializados — evita double-spend.
 */
router.post("/posts/:postId/gorjeta", requireAuth, validate(gorjetaSchema), async (req: AuthRequest, res): Promise<void> => {
  const postId = parseInt(req.params['postId'] as string, 10);
  const { valor, chave } = req.body as { valor: number; chave?: string };
  const senderId = req.userId!;
  const pedidoHash = chave ? hashPedidoGorjeta("post", postId, valor, null) : null;

  try {
    // Repetição com a mesma chave (a gorjeta já foi feita): devolve a original ANTES das validações de estado, sem cobrar.
    if (chave && pedidoHash) {
      const anterior = await lerCompraPorChave(db, senderId, chave, pedidoHash);
      if (anterior) { res.status(201).json({ purchase: compraParaResposta(await compraDoComprador(db, anterior)) }); return; }
    }

    // Leitura do post fora da transação — não precisa de lock (só leitura).
    const [post] = await db
      .select({ autorId: postsTable.autorId, mais18: postsTable.mais18 })
      .from(postsTable)
      // postVisivel: não se dá gorjeta a conteúdo retirado nem a uma conta inativa (suspensa ou encerrada).
      .where(and(eq(postsTable.id, postId), postVisivel()))
      .limit(1);

    if (!post) { res.status(404).json({ error: "Post não encontrado." }); return; }
    // Post de uma conta de administração: não recebe gorjetas (como se o post não existisse), ANTES de qualquer cobrança.
    if (await idEContaAdmin(post.autorId)) { res.status(404).json({ error: "Post não encontrado." }); return; }
    // Conteúdo +18 que o remetente não vê: 404 ANTES de qualquer cobrança.
    if (bloqueadoMais18(await lerVisualizador(senderId), post)) { res.status(404).json({ error: "Post não encontrado." }); return; }
    if (post.autorId === senderId) { res.status(400).json({ error: "Não podes dar gorjeta ao teu próprio post." }); return; }
    // Par bloqueado (em qualquer dos sentidos): a mesma resposta de um post que não existe, ANTES de qualquer cobrança.
    if (await bloqueadoEntre(senderId, post.autorId)) { res.status(404).json({ error: "Post não encontrado." }); return; }
    // PR 23 (Colab): numa colaboração ATIVA a gorjeta divide-se entre a autora e a parceira; a parceira não dá gorjeta à própria publicação; um bloqueio com a parceira também esconde o post.
    const colab = await colabAtivaDoPost(db, postId);
    if (colab) {
      if (colab.parceiraId === senderId) { res.status(400).json({ error: "Não podes dar gorjeta ao teu próprio post." }); return; }
      if (await bloqueadoEntre(senderId, colab.parceiraId)) { res.status(404).json({ error: "Post não encontrado." }); return; }
    }

    const purchase = await db.transaction(async (tx) => {
      // 1. Bloquear as linhas do remetente e do criador (FOR UPDATE, por id crescente) para serializar pedidos concorrentes
      //    sem deadlock A→B / B→A.
      const sender = (await bloquearUtilizadores(tx, [senderId, post.autorId, colab?.parceiraId])).get(senderId);

      if (!sender) throw new PaymentError("Utilizador não encontrado.", 404);

      // 1b. Idempotência (sob o lock do remetente e antes de qualquer débito): a mesma (remetente, chave) devolve a compra original.
      if (chave && pedidoHash) {
        const anterior = await lerCompraPorChave(tx, senderId, chave, pedidoHash);
        if (anterior) return anterior;
      }

      // 1c. PR 23: com as linhas bloqueadas, a colaboração tem de continuar ATIVA (terminá-la bloqueia a mesma linha): nunca se dá gorjeta a meio do fim.
      const colabViva = colab ? await bloquearColabAtiva(tx, colab.id) : null;
      if (colab && !colabViva) throw new PaymentError("Post não encontrado.", 404);
      if (!(await postAindaPublicado(tx, postId))) throw new PaymentError("Post não encontrado.", 404);

      // 2. Verificar saldo suficiente.
      if (Number(sender.saldo) < valor) {
        throw new PaymentError("Saldo insuficiente para enviar esta gorjeta.", 402);
      }

      // 2b. Ler taxa de comissão activa (FOR SHARE — impede alteração durante a transação).
      const commissionRate = await getCommissionRate(tx, post.autorId);
      const { valorCriador, comissao } = comissaoParaCobranca(valor, commissionRate);

      // 3. Debitar saldo do remetente (valor total — o fã paga sempre o valor cheio).
      await tx
        .update(usersTable)
        .set({ saldo: sql`${usersTable.saldo} - ${valor}` })
        .where(eq(usersTable.id, senderId));

      let p: typeof purchasesTable.$inferSelect;
      if (colabViva) {
        // 4+5. PR 23: creditar a autora e a parceira (o líquido divide-se) e registar as duas linhas, no serviço único da colaboração; a chave de idempotência fica na linha da autora.
        p = await registarVendaColab(tx, { colab: colabViva, compradorId: senderId, tipo: "gorjeta", postId, valor, comissao, taxaComissao: commissionRate, descricao: `Gorjeta ao post #${postId}`, ...(chave ? { chave, pedidoHash } : {}) });
      } else {
        // 4. Creditar ganhos do criador (apenas a sua parte líquida após comissão).
        await tx
          .update(usersTable)
          .set({ ganhos: sql`${usersTable.ganhos} + ${valorCriador}::numeric` })
          .where(eq(usersTable.id, post.autorId));

        // 5. Registar transação com comissão da plataforma gravada.
        [p] = await tx
          .insert(purchasesTable)
          .values({
            compradorId: senderId,
            vendedorId: post.autorId,
            tipo: "gorjeta",
            valor: String(valor),
            comissao,
            taxaComissao: String(commissionRate),
            conteudoId: postId,
            descricao: `Gorjeta ao post #${postId}`,
            ...(chave ? { chaveIdempotencia: chave, pedidoHash } : {}),
          })
          .returning();
      }

      // 6. Notificação ao criador, NA MESMA transação do pagamento (só existe se a gorjeta se concretizou; a repetição idempotente
      //    devolveu antes e não chega aqui). Sem alvo: o front só trata alvo de «gorjeta_recebida» como conversa.
      await tx.insert(notificationsTable).values({
        destinatarioId: post.autorId, tipo: "gorjeta_recebida", atorId: senderId, alvoId: null,
        mensagem: colabViva
          ? `enviou-te uma gorjeta de ${formatarKz(Math.round((Number(p.valor) - Number(p.comissao)) * 100) / 100)} Kz (a tua parte) numa publicação em colaboração`
          : `enviou-te uma gorjeta de ${formatarKz(valor)} Kz no teu post`,
      });

      return p;
    });

    res.status(201).json({ purchase: compraParaResposta(await compraDoComprador(db, purchase)) });
  } catch (err) {
    // Corrida que escapou à leitura: o índice único recusou o segundo insert; repete-se a leitura e devolve-se a original.
    if (chave && pedidoHash && foiViolacaoDaChave(err)) {
      try {
        const anterior = await lerCompraPorChave(db, senderId, chave, pedidoHash);
        if (anterior) { res.status(201).json({ purchase: compraParaResposta(await compraDoComprador(db, anterior)) }); return; }
      } catch (e2) { err = e2; }
    }
    if (err instanceof ChaveReutilizadaError) {
      res.status(409).json({ error: err.message, codigo: err.codigo });
      return;
    }
    if (err instanceof CommissionNotConfiguredError) {
      req.log?.error({ motivo: err.motivo }, "Comissão não configurada: pagamento recusado, nada foi cobrado");
      res.status(503).json({ error: err.message });
      return;
    }
    if (err instanceof PaymentError) {
      res.status(err.httpStatus).json({ error: err.message });
      return;
    }
    req.log.error({ err }, "Gorjeta error");
    res.status(500).json({ error: "Erro interno." });
  }
});

const GORJETAS_MAX_LIMIT = 50;

/**
 * GET /api/users/:username/gorjetas?page=1&limit=20
 * Criador autenticado: recebe histórico paginado + agregado (total Kz, count total).
 * Outros utilizadores autenticados: recebe apenas agregado.
 * Sem autenticação: 401.
 *
 * Usa o índice purchases_vendedor_tipo_criado_em_idx para evitar full-scans.
 */
router.get("/users/:username/gorjetas", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(GORJETAS_MAX_LIMIT, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));
  const offset = (page - 1) * limit;

  try {
    const [creator] = await db
      .select({ id: usersTable.id, username: usersTable.username })
      .from(usersTable)
      .where(eq(usersTable.username, String(req.params['username'] ?? '').toLowerCase()))   // PR 33: o @ guarda-se em minúsculas
      .limit(1);

    if (!creator) { res.status(404).json({ error: "Utilizador não encontrado." }); return; }

    const whereClause = and(eq(purchasesTable.vendedorId, creator.id), eq(purchasesTable.tipo, "gorjeta"));

    // Agregado (total Kz e contagem) — sempre necessário, independente do role
    const [agg] = await db
      .select({
        totalValor: sql<string>`coalesce(sum(${purchasesTable.valor}), 0)`,
        totalCount: sql<number>`count(*)::int`,
      })
      .from(purchasesTable)
      .where(whereClause);

    const total = Number(agg?.totalValor ?? 0);
    const count = agg?.totalCount ?? 0;

    // Apenas o próprio criador vê o histórico detalhado paginado
    if (req.userId === creator.id) {
      const gorjetas = await db
        .select({
          id: purchasesTable.id,
          valor: purchasesTable.valor,
          conteudoId: purchasesTable.conteudoId,
          descricao: purchasesTable.descricao,
          criadoEm: purchasesTable.criadoEm,
        })
        .from(purchasesTable)
        .where(whereClause)
        .orderBy(desc(purchasesTable.criadoEm))
        .limit(limit)
        .offset(offset);

      res.json({
        gorjetas,
        total,
        count,
        page,
        hasMore: offset + gorjetas.length < count,
      });
    } else {
      res.json({ total, count });
    }
  } catch (err) {
    req.log.error({ err }, "Get gorjetas error");
    res.status(500).json({ error: "Erro interno." });
  }
});

export default router;
