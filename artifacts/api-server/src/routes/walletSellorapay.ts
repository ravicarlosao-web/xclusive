/**
 * Carregamento de saldo pela Sellorapay (rotas autenticadas, em /api/wallet):
 *   GET  /wallet/topup/sellorapay/config        se a Sellorapay está disponível para ESTA conta (fornecedor ativo + lista de teste), o mínimo, o máximo e os métodos disponíveis (GET /methods em cache curto)
 *   POST /wallet/topup/sellorapay/express       {valor, telefone}  Multicaixa Express (o utilizador aprova na app Multicaixa Express; a resposta pode demorar até ~25 s)
 *   POST /wallet/topup/sellorapay/referencia    {valor}            Referência Multicaixa (a entidade e a referência podem chegar uns segundos depois)
 *   GET  /wallet/topup/sellorapay/:id/estado    estado do pedido (só o dono); lê SÓ a nossa base de dados, nunca chama o fornecedor
 * Sem SELLORAPAY_SECRET_KEY / SELLORAPAY_WEBHOOK_SECRET válidas respondem 503 (o resto da API funciona). Nada aqui regista chaves, telefones nem corpos.
 */
import { Router, type Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db, topupRequestsTable, pagamentosExternosTable } from "@workspace/db";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { exigirRecargasAtivas } from "../lib/recargas";
import { lerConfigSellorapay, type MetodoSellorapay } from "../lib/sellorapay";
import { criarCarregamentoSellorapay, elegivelSellorapay, lerSettingsSellorapay, metodosDisponiveis, MSG_INDISPONIVEL, type ResultadoCriarSellorapay } from "../lib/sellorapayServico";
import { erroSeguro } from "../lib/erroSeguro";
import { cancelarPedidoSellorapay, MOTIVO_CANCELADO } from "../lib/sellorapayCancelar";

const router = Router();
const INDISPONIVEL = { error: MSG_INDISPONIVEL, codigo: "servico_indisponivel" };

/** O último pedido Sellorapay ainda pendente desta conta (para o ecrã de carregar mostrar «Cancelar pedido»), ou null. Nunca devolve o telefone. */
async function pedidoPendente(userId: number): Promise<{ id: number; valor: number; metodo: string | null; criadoEm: string } | null> {
  const [r] = await db.select({ id: topupRequestsTable.id, amount: topupRequestsTable.amount, metodo: pagamentosExternosTable.metodo, criadoEm: topupRequestsTable.criadoEm })
    .from(topupRequestsTable).innerJoin(pagamentosExternosTable, eq(pagamentosExternosTable.topupRequestId, topupRequestsTable.id))
    .where(and(eq(topupRequestsTable.userId, userId), eq(topupRequestsTable.status, "processando"), eq(pagamentosExternosTable.fornecedor, "sellorapay"))).orderBy(desc(topupRequestsTable.id)).limit(1);
  return r ? { id: r.id, valor: Number(r.amount), metodo: r.metodo, criadoEm: r.criadoEm.toISOString() } : null;
}

router.get("/wallet/topup/sellorapay/config", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const cfg = lerConfigSellorapay(), s = await lerSettingsSellorapay();
    const ativo = elegivelSellorapay(s, cfg, req.userId!);
    const pendente = await pedidoPendente(req.userId!);
    if (!ativo || !cfg) { res.json({ ativo: false, pendente }); return; }
    const m = await metodosDisponiveis(cfg);
    res.json({ ativo: true, valorMin: s.minKz, valorMax: s.maxKz, metodos: { express: m?.express ?? null, referencia: m?.referencia ?? null }, pendente });
  } catch (err) { req.log?.error(erroSeguro(err), "Sellorapay: erro ao ler a configuração"); res.status(500).json({ error: "Erro ao obter a configuração." }); }
});

/** Nunca devolve o telefone. */
function responder(res: Response, r: ResultadoCriarSellorapay): void {
  if (!r.ok) {
    if (r.erro.retryAfterS) res.setHeader("Retry-After", String(r.erro.retryAfterS));
    res.status(r.erro.http).json({ error: r.erro.mensagem, codigo: r.erro.codigo, ...(r.erro.retryAfterS ? { retryAfterS: r.erro.retryAfterS } : {}) });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(r.emVerificacao ? 202 : 201).json({ ok: true, topupId: r.topupId, metodo: r.metodo, valor: r.valor, emVerificacao: r.emVerificacao, aGerarReferencia: r.aGerarReferencia,
    ...(r.entidade && r.referencia ? { referencia: { entidade: r.entidade, referencia: r.referencia, validaAte: r.validaAte ?? null } } : {}) });
}

const criar = (metodo: MetodoSellorapay) => async (req: AuthRequest, res: Response): Promise<void> => {
  const cfg = lerConfigSellorapay();
  if (!cfg) { res.status(503).json(INDISPONIVEL); return; }
  try { responder(res, await criarCarregamentoSellorapay(cfg, req.userId!, req.body?.valor, { metodo, telefone: req.body?.telefone })); }
  catch (err) { req.log?.error(erroSeguro(err), "Sellorapay: erro ao criar o carregamento"); res.status(500).json({ error: "Erro ao criar o pedido de carregamento." }); }
};
router.post("/wallet/topup/sellorapay/express", requireAuth, exigirRecargasAtivas, criar("multicaixa_express"));
router.post("/wallet/topup/sellorapay/referencia", requireAuth, exigirRecargasAtivas, criar("reference"));

/** Estado do pedido (só o dono): para o ecrã consultar de ~3 em 3 s. `resultado`: pago | recusado | pendente | revisao. Só lê a nossa base de dados. */
router.get("/wallet/topup/sellorapay/:id/estado", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "ID inválido." }); return; }
  try {
    const [r] = await db.select({ id: topupRequestsTable.id, status: topupRequestsTable.status, amount: topupRequestsTable.amount, estado: pagamentosExternosTable.estado, metodo: pagamentosExternosTable.metodo, idExterno: pagamentosExternosTable.idExterno,
      entidade: pagamentosExternosTable.entidade, referencia: pagamentosExternosTable.referencia, validaAte: pagamentosExternosTable.validaAte, telefoneMascarado: pagamentosExternosTable.telefoneMascarado })
      .from(topupRequestsTable).innerJoin(pagamentosExternosTable, eq(pagamentosExternosTable.topupRequestId, topupRequestsTable.id))
      .where(and(eq(topupRequestsTable.id, id), eq(topupRequestsTable.userId, req.userId!), eq(pagamentosExternosTable.fornecedor, "sellorapay"))).limit(1);
    if (!r) { res.status(404).json({ error: "Pedido não encontrado." }); return; }
    const resultado = r.status === "aprovado" ? "pago" : r.status === "rejeitado" ? "recusado" : r.status === "revisao_manual" ? "revisao" : "pendente";
    const [mot] = await db.select({ m: pagamentosExternosTable.motivoRevisao }).from(pagamentosExternosTable).where(eq(pagamentosExternosTable.topupRequestId, r.id)).limit(1);
    res.setHeader("Cache-Control", "no-store");
    res.json({ id: r.id, status: r.status, resultado, pagamento: r.estado, ...(resultado === "recusado" && mot?.m === MOTIVO_CANCELADO ? { canceladoPeloUtilizador: true } : {}), metodo: r.metodo, valor: Number(r.amount), emVerificacao: r.estado === "a_criar" && resultado === "pendente",
      aGerarReferencia: r.metodo === "reference" && resultado === "pendente" && !r.entidade,
      ...(r.metodo === "reference" && r.entidade && r.referencia ? { referencia: { entidade: r.entidade, referencia: r.referencia, validaAte: r.validaAte ? r.validaAte.toISOString() : null } } : {}),
      ...(r.metodo === "multicaixa_express" && r.telefoneMascarado ? { telefoneMascarado: r.telefoneMascarado } : {}) });
  } catch (err) { req.log?.error(erroSeguro(err), "Sellorapay: erro ao ler o estado"); res.status(500).json({ error: "Erro ao obter o estado do pedido." }); }
});

/** «Cancelar pedido»: cancelamento LOCAL pelo dono (não fala com a Sellorapay). O pagamento tardio continua creditável (lib/sellorapayCancelar.ts). */
router.post("/wallet/topup/sellorapay/:id/cancelar", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "ID inválido." }); return; }
  try {
    const r = await cancelarPedidoSellorapay(req.userId!, id);
    res.setHeader("Cache-Control", "no-store");
    if (!r.ok) { res.status(r.http).json({ error: r.mensagem, codigo: r.codigo }); return; }
    res.json({ ok: true, id });
  } catch (err) { req.log?.error(erroSeguro(err), "Sellorapay: erro ao cancelar o pedido"); res.status(500).json({ error: "Erro ao cancelar o pedido." }); }
});

export default router;
