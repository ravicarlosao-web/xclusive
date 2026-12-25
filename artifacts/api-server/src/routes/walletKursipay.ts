/**
 * Carregamento de saldo pela kursiPay (rotas autenticadas, em /api/wallet):
 *   GET  /wallet/topup/kursipay/config   se a opção «Pagar online» está disponível para ESTA conta (chave ligada e elegível) e os limites
 *   POST /wallet/topup/kursipay          cria o pedido interno e o pagamento; devolve o URL absoluto do checkout
 *   GET  /wallet/topup/kursipay/:id      estado do pedido (do próprio utilizador), para o ecrã consultar enquanto está aberto
 * Sem KURSIPAY_SECRET_KEY / KURSIPAY_WEBHOOK_SECRET válidas respondem 503 (o resto da API funciona). Nada aqui imprime chaves.
 */
import { Router } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, topupRequestsTable, kursipayPagamentosTable } from "@workspace/db";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { exigirRecargasAtivas } from "../lib/recargas";
import { lerConfigKursipay } from "../lib/kursipay";
import { criarCarregamentoKursipay, PRAZO_PEDIDO_H, elegivel, elegivelDireto, elegivelEmbutido, elegivelHospedado, lerSettingsKursipay, type ResultadoCriar } from "../lib/kursipayServico";
import { VALOR_MIN } from "../lib/carregamento";
import { erroSeguro } from "../lib/erroSeguro";
import { cancelarPedidoKursipay } from "../lib/kursipayCancelar";

const router = Router();
export const MSG_EM_VERIFICACAO = "Estamos a confirmar o teu pedido com a kursiPay. Se aprovares na app Multicaixa Express, o saldo é creditado automaticamente em alguns minutos.";
const INDISPONIVEL = { error: "O pagamento online não está disponível de momento. Usa a transferência bancária.", codigo: "servico_indisponivel" };

router.get("/wallet/topup/kursipay/config", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const cfg = lerConfigKursipay(); const s = await lerSettingsKursipay();
    const ativo = !!cfg && elegivel(s, cfg, req.userId!);
    const direto = !!cfg && elegivelDireto(s, cfg, req.userId!);   // cobrança direta: precisa também da chave kursipay_direto_ativo (em produção e em sandbox); NÃO depende da do hospedado
    const hospedado = !!cfg && elegivelHospedado(s, cfg, req.userId!);   // «Pagar online»: chave própria kursipay_hospedado_ativo (ausente = desligado)
    const embutido = !!cfg && elegivelEmbutido(s, cfg, req.userId!);   // «Pagar online» dentro de um cartão com iframe (chave kursipay_hospedado_embutido; ausente = desligada)
    const pendente = await pedidoPendente(req.userId!);
    res.json({ ativo, hospedado, embutido, direto, pendente, ...(ativo ? { valorMin: VALOR_MIN, valorMax: s.valorMaxKz } : {}) });
  } catch (err) { req.log?.error(erroSeguro(err), "kursiPay: erro ao ler a configuração"); res.status(500).json({ error: "Erro ao obter a configuração." }); }
});

/** O último pedido kursiPay ainda pendente (recente) desta conta, para o ecrã de carregar mostrar «Continuar pagamento» / «Cancelar pedido». Nunca devolve o telefone. */
async function pedidoPendente(userId: number) {
  const [r] = await db.select({ id: topupRequestsTable.id, amount: topupRequestsTable.amount, criadoEm: topupRequestsTable.criadoEm, estado: kursipayPagamentosTable.estado, modo: kursipayPagamentosTable.modo, metodo: kursipayPagamentosTable.metodo,
    checkoutUrl: kursipayPagamentosTable.checkoutUrl, entidade: kursipayPagamentosTable.entidade, referencia: kursipayPagamentosTable.referencia, validaAte: kursipayPagamentosTable.validaAte })
    .from(topupRequestsTable).innerJoin(kursipayPagamentosTable, eq(kursipayPagamentosTable.topupRequestId, topupRequestsTable.id))
    .where(and(eq(topupRequestsTable.userId, userId), inArray(topupRequestsTable.status, ["processando", "pendente"]), inArray(kursipayPagamentosTable.estado, ["pending", "em_verificacao"]), sql`${topupRequestsTable.criadoEm} > now() - (${PRAZO_PEDIDO_H} * interval '1 hour')`))
    .orderBy(desc(topupRequestsTable.id)).limit(1);
  return r ? { id: r.id, valor: Number(r.amount), modo: r.modo, metodo: r.metodo, emVerificacao: r.estado === "em_verificacao", criadoEm: r.criadoEm.toISOString(),
    ...(r.modo === "hospedado" && r.checkoutUrl ? { checkoutUrl: r.checkoutUrl } : {}),
    ...(r.metodo === "reference" && r.entidade && r.referencia ? { referencia: { entidade: r.entidade, referencia: r.referencia, validaAte: r.validaAte ? r.validaAte.toISOString() : null } } : {}) } : null;
}

/** Responde a um resultado de criação (hospedado ou direto). Nunca devolve o telefone: no Express só o topupId. */
function responder(res: import("express").Response, r: ResultadoCriar): void {
  if (!r.ok) {
    if (r.erro.retryAfterS) res.setHeader("Retry-After", String(r.erro.retryAfterS));
    res.status(r.erro.http).json({ error: r.erro.mensagem, codigo: r.erro.codigo, ...(r.erro.pedidoId !== undefined ? { pedidoId: r.erro.pedidoId } : {}) });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  // Criação ambígua (tempo limite, 409, 5xx…): NÃO é um erro. O pedido fica «em verificação» e resolve-se sozinho (webhooks, consulta e varredor).
  if (r.emVerificacao) { res.status(202).json({ ok: true, topupId: r.topupId, emVerificacao: true, ...(r.metodo ? { metodo: r.metodo } : {}), valor: r.valor, mensagem: MSG_EM_VERIFICACAO }); return; }
  if (r.metodo === "reference" && r.referencia) { res.status(201).json({ ok: true, topupId: r.topupId, metodo: r.metodo, entidade: r.referencia.entity, referencia: r.referencia.reference, valor: r.valor, validaAte: r.referencia.dueAt }); return; }
  if (r.metodo) { res.status(201).json({ ok: true, topupId: r.topupId, metodo: r.metodo }); return; }
  res.status(201).json({ ok: true, topupId: r.topupId, checkoutUrl: r.checkoutUrl });
}

// Checkout hospedado («Pagar online»): a kursiPay mostra a página de pagamento. A cobrança direta tem endpoints próprios (abaixo); aqui `method` não existe.
router.post("/wallet/topup/kursipay", requireAuth, exigirRecargasAtivas, async (req: AuthRequest, res): Promise<void> => {
  const cfg = lerConfigKursipay();
  if (!cfg) { res.status(503).json(INDISPONIVEL); return; }
  if (req.body?.method !== undefined) { res.status(400).json({ error: "Método de pagamento inválido.", codigo: "metodo_invalido" }); return; }
  try { responder(res, await criarCarregamentoKursipay(cfg, req.userId!, req.body?.amount)); }
  catch (err) {
    req.log?.error(erroSeguro(err), "kursiPay: erro ao criar o carregamento");
    res.status(500).json({ error: "Erro ao criar o pedido de carregamento." });
  }
});

// Cobrança DIRETA (sem sair do site). Express: {valor, telefone}; Referência: {valor}. Corpos e erros nunca incluem o telefone.
router.post("/wallet/topup/kursipay/express", requireAuth, exigirRecargasAtivas, async (req: AuthRequest, res): Promise<void> => {
  const cfg = lerConfigKursipay();
  if (!cfg) { res.status(503).json(INDISPONIVEL); return; }
  try { responder(res, await criarCarregamentoKursipay(cfg, req.userId!, req.body?.valor, { metodo: "multicaixa_express", telefone: req.body?.telefone })); }
  catch (err) { req.log?.error(erroSeguro(err), "kursiPay: erro ao criar o pagamento Express"); res.status(500).json({ error: "Erro ao criar o pedido de carregamento." }); }
});
router.post("/wallet/topup/kursipay/referencia", requireAuth, exigirRecargasAtivas, async (req: AuthRequest, res): Promise<void> => {
  const cfg = lerConfigKursipay();
  if (!cfg) { res.status(503).json(INDISPONIVEL); return; }
  try { responder(res, await criarCarregamentoKursipay(cfg, req.userId!, req.body?.valor, { metodo: "reference" })); }
  catch (err) { req.log?.error(erroSeguro(err), "kursiPay: erro ao criar a referência"); res.status(500).json({ error: "Erro ao criar o pedido de carregamento." }); }
});

/** Estado do pedido (só o dono): para o pop-up consultar de ~3 em 3 s. `resultado`: pago | recusado | pendente | revisao. */
router.get("/wallet/topup/kursipay/:id/estado", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "ID inválido." }); return; }
  try {
    const [r] = await db.select({ id: topupRequestsTable.id, status: topupRequestsTable.status, amount: topupRequestsTable.amount, estado: kursipayPagamentosTable.estado, modo: kursipayPagamentosTable.modo, metodo: kursipayPagamentosTable.metodo,
      entidade: kursipayPagamentosTable.entidade, referencia: kursipayPagamentosTable.referencia, validaAte: kursipayPagamentosTable.validaAte, telefoneMascarado: kursipayPagamentosTable.telefoneMascarado, checkoutUrl: kursipayPagamentosTable.checkoutUrl })
      .from(topupRequestsTable).innerJoin(kursipayPagamentosTable, eq(kursipayPagamentosTable.topupRequestId, topupRequestsTable.id))
      .where(and(eq(topupRequestsTable.id, id), eq(topupRequestsTable.userId, req.userId!))).limit(1);
    if (!r) { res.status(404).json({ error: "Pedido não encontrado." }); return; }
    const resultado = r.status === "aprovado" ? "pago" : r.status === "rejeitado" ? "recusado" : r.status === "revisao_manual" ? "revisao" : "pendente";
    res.setHeader("Cache-Control", "no-store");
    res.json({ id: r.id, status: r.status, resultado, pagamento: r.estado, modo: r.modo, metodo: r.metodo, valor: Number(r.amount),
      ...(r.estado === "em_verificacao" ? { emVerificacao: true } : {}), ...(r.estado === "cancelado" ? { canceladoPeloUtilizador: true } : {}),
      ...(r.modo === "hospedado" && resultado === "pendente" && r.checkoutUrl ? { checkoutUrl: r.checkoutUrl } : {}),
      ...(r.metodo === "reference" && r.entidade && r.referencia ? { referencia: { entidade: r.entidade, referencia: r.referencia, validaAte: r.validaAte ? r.validaAte.toISOString() : null } } : {}),
      ...(r.metodo === "multicaixa_express" && r.telefoneMascarado ? { telefoneMascarado: r.telefoneMascarado } : {}) });
  } catch (err) { req.log?.error(erroSeguro(err), "kursiPay: erro ao ler o estado"); res.status(500).json({ error: "Erro ao obter o estado do pedido." }); }
});

/** «Cancelar pedido»: cancelamento LOCAL (a kursiPay não tem cancelamento), só o dono, só enquanto pendente. Nunca impede nem duplica o crédito se a kursiPay confirmar depois. */
router.post("/wallet/topup/kursipay/:id/cancelar", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "ID inválido." }); return; }
  try {
    const r = await cancelarPedidoKursipay(req.userId!, id);
    res.setHeader("Cache-Control", "no-store");
    if (!r.ok) { res.status(r.http).json({ error: r.mensagem, codigo: r.codigo }); return; }
    res.json({ ok: true, cancelado: true });
  } catch (err) { req.log?.error(erroSeguro(err), "kursiPay: erro ao cancelar o pedido"); res.status(500).json({ error: "Erro ao cancelar o pedido." }); }
});

router.get("/wallet/topup/kursipay/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "ID inválido." }); return; }
  try {
    const [r] = await db.select({ id: topupRequestsTable.id, status: topupRequestsTable.status, amount: topupRequestsTable.amount, estado: kursipayPagamentosTable.estado, externalRef: topupRequestsTable.externalRef })
      .from(topupRequestsTable).innerJoin(kursipayPagamentosTable, eq(kursipayPagamentosTable.topupRequestId, topupRequestsTable.id))
      .where(and(eq(topupRequestsTable.id, id), eq(topupRequestsTable.userId, req.userId!))).limit(1);
    if (!r) { res.status(404).json({ error: "Pedido não encontrado." }); return; }
    res.setHeader("Cache-Control", "no-store");
    const ref = r.externalRef as { entity?: unknown; reference?: unknown; dueAt?: unknown } | null;
    res.json({ id: r.id, status: r.status, amount: Number(r.amount), pagamento: r.estado, ...(ref && typeof ref.entity === "string" && typeof ref.reference === "string" ? { referencia: { entity: ref.entity, reference: ref.reference, dueAt: typeof ref.dueAt === "string" ? ref.dueAt : null } } : {}) });
  } catch (err) { req.log?.error(erroSeguro(err), "kursiPay: erro ao ler o estado"); res.status(500).json({ error: "Erro ao obter o estado do pedido." }); }
});

export default router;
