/**
 * Webhook da Sellorapay: POST /api/webhooks/sellorapay (registado em app.ts com o corpo CRU, antes de qualquer express.json, com limite de corpo pequeno; ENCAIXE-PR-SELLORAPAY-WEBHOOK do PR 1).
 *
 *  a) X-Sellorapay-Signature verificada de forma rígida ANTES de tudo (HMAC-SHA256 de «<t>.<corpo exato>», tempo constante, carimbo ≤ 300 s e nunca no futuro) → senão 400 sem efeito nenhum;
 *  b) X-Sellorapay-Event-Id (estável entre repetições) é a chave da deduplicação, gravada em pagamento_eventos NA MESMA transação que o efeito; o 2xx só vai depois do commit;
 *  c) payment.completed NUNCA credita pelo corpo: faz GET /payments/{id} (chave secreta) e só então aplicarPagamento (estado completed e valor, referência e livemode conferidos contra o NOSSO registo; senão revisão manual
 *     com alerta aos administradores). Se o GET falhar, 5xx SEM registar o evento: a Sellorapay repete;
 *  d) payment.pending guarda entidade, referência e validade só para mostrar; payment.failed e payment.expired atualizam o estado local (nunca desfazem um crédito já feito);
 *  e) webhook.test: 200, regista, não credita; qualquer outro tipo: regista e ignora.
 * Formato (contrato): corpo { id: "evt_…", type, created_at, livemode, data: {payment} } e cabeçalhos X-Sellorapay-Event, X-Sellorapay-Event-Id (igual ao id do corpo), X-Sellorapay-Signature. Cada pagamento gera no máximo um evento de cada tipo.
 * Responde 2xx em menos de 8 s (o GET de confirmação tem 6 s). Nunca se regista o corpo, os cabeçalhos nem segredos: só ids, o tipo e o resultado.
 */
import type { Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, pagamentosExternosTable, pagamentoEventosTable } from "@workspace/db";
import { SellorapayErro, lerConfigSellorapay, lerEnvelope, obterPagamentoSellorapay, verificarAssinaturaSellorapay } from "../lib/sellorapay";
import { aplicarPagamento, registarEventoPagamento, fecharEventoPagamento } from "../lib/pagamentos";
import { normalizarSellorapay, provedorSellorapay } from "../lib/pagamentos/sellorapayAdaptador";
import { notificarAdmins } from "../lib/takedown";
import { erroSeguro } from "../lib/erroSeguro";

const FORNECEDOR = "sellorapay" as const;
const TEMPO_GET_WEBHOOK_MS = 6000;
const RE_EVENTO = /^[A-Za-z0-9_.:-]{1,100}$/;

export async function sellorapayWebhookHandler(req: Request, res: Response): Promise<void> {
  const cfg = lerConfigSellorapay();
  if (!cfg) { req.log?.error({ codigo: "sellorapay_config" }, "Sellorapay webhook recusado: configuração em falta ou inválida."); res.status(503).json({ error: "Webhook não configurado." }); return; }
  const rejeitar = (motivo: string) => { req.log?.warn({ codigo: "sellorapay_webhook_recusado", motivo }, "Sellorapay webhook recusado"); res.status(400).json({ error: "Pedido inválido." }); };

  // a) assinatura sobre o corpo CRU (sem corpo cru não há assinatura possível)
  const raw: unknown = req.body;
  if (!Buffer.isBuffer(raw) || raw.length === 0) return rejeitar("corpo");
  if (!verificarAssinaturaSellorapay(raw, req.headers["x-sellorapay-signature"], cfg.segredoWebhook)) return rejeitar("assinatura");

  // b) id do evento e corpo
  const eventoId = req.headers["x-sellorapay-event-id"];
  if (typeof eventoId !== "string" || !RE_EVENTO.test(eventoId)) return rejeitar("evento_id");
  let json: unknown; try { json = JSON.parse(raw.toString("utf8")); } catch { return rejeitar("json"); }
  // Envelope do contrato: { id: "evt_…", type, created_at, livemode, data: payment }; o id do corpo TEM de ser o do cabeçalho X-Sellorapay-Event-Id.
  const env = lerEnvelope(json);
  const ev = provedorSellorapay.interpretarEvento(json);
  if (!env || !ev) return rejeitar("envelope");
  if (env.id !== eventoId) return rejeitar("evento_id_diferente");
  const pagamento = env.pagamento;
  if (ev.tipo.startsWith("payment.") && !ev.ignorar && !pagamento) return rejeitar("pagamento_ilegivel");   // evento de pagamento sem id legível: recusa-se (sem registar) para a Sellorapay repetir/avisar
  const ctx = { fornecedor: FORNECEDOR, eventoId, tipo: ev.tipo, idExterno: pagamento?.id ?? null };

  try {
    // Repetição já processada: 200 sem trabalho (a deduplicação final é a da transação).
    const [dup] = await db.select({ id: pagamentoEventosTable.id }).from(pagamentoEventosTable).where(and(eq(pagamentoEventosTable.fornecedor, FORNECEDOR), eq(pagamentoEventosTable.eventoId, eventoId))).limit(1);
    if (dup) { res.status(200).json({ received: true, duplicado: true }); return; }

    // webhook.test (e qualquer tipo sem efeito financeiro): regista e responde 200; nunca credita.
    if (ev.ignorar || !pagamento) {
      const r = await db.transaction(async (tx) => (await registarEventoPagamento(tx, { ...ctx, resultado: ev.tipo === "webhook.test" ? "teste" : "ignorado_tipo" })) ? "registado" : "duplicado");
      req.log?.info({ evento: eventoId, tipo: ev.tipo, resultado: r }, "Sellorapay webhook");
      res.status(200).json({ received: true, ...(r === "duplicado" ? { duplicado: true } : {}) }); return;
    }

    // c) payment.completed: confirmação autoritativa ANTES da transação (um GET falhado → 5xx e o evento NÃO fica registado: a Sellorapay repete).
    let confirmado = null as ReturnType<typeof normalizarSellorapay> | null;
    if (ev.estadoSugerido === "completed") {
      try { confirmado = normalizarSellorapay(await obterPagamentoSellorapay(cfg, pagamento.id, { timeoutMs: TEMPO_GET_WEBHOOK_MS, repetir: false })); }
      catch (e) { const k = e instanceof SellorapayErro ? e : null; req.log?.warn({ codigo: "sellorapay_confirmacao_falhou", evento: eventoId, tipo: k?.tipo ?? "desconhecido", http: k?.http ?? 0 }, "Sellorapay webhook: não foi possível confirmar o pagamento"); res.status(502).json({ error: "Confirmação indisponível." }); return; }
      if (confirmado.estado !== "completed") { req.log?.warn({ codigo: "sellorapay_nao_completo", evento: eventoId }, "Sellorapay webhook: o evento diz «completed» mas o fornecedor não confirma: sem crédito"); res.status(409).json({ error: "Pagamento ainda não confirmado." }); return; }
    }
    // pending/failed/expired: o estado é o do TIPO do evento (a assinatura garante a origem); nunca credita (só o completed confirmado por GET credita).
    const aplicar = confirmado ?? { ...normalizarSellorapay(pagamento), estado: ev.estadoSugerido ?? "pending" };

    const resultado = await db.transaction(async (tx) => {
      // dedupe NA MESMA transação que o efeito
      if (!(await registarEventoPagamento(tx, { ...ctx, resultado: "processado" }))) return "duplicado";
      const r = await aplicarPagamento(tx, { fornecedor: FORNECEDOR, confirmado: aplicar, eventoId });
      // d) detalhes da Referência só para mostrar
      if ((pagamento.entidade || pagamento.referenciaMulticaixa || pagamento.validaAte) && r.resultado !== "desconhecido") {
        await tx.update(pagamentosExternosTable).set({ ...(pagamento.entidade ? { entidade: pagamento.entidade } : {}), ...(pagamento.referenciaMulticaixa ? { referencia: pagamento.referenciaMulticaixa } : {}), ...(pagamento.validaAte ? { validaAte: pagamento.validaAte } : {}) })
          .where(and(eq(pagamentosExternosTable.fornecedor, FORNECEDOR), eq(pagamentosExternosTable.idExterno, pagamento.id)));
      }
      let nome: string = r.resultado;
      if (r.resultado === "revisao") nome = `revisao_${r.motivo}`;
      if (r.resultado === "desconhecido" && ev.estadoSugerido === "completed") await notificarAdmins(tx, `Sellorapay: pagamento ${pagamento.id} CONFIRMADO mas sem carregamento nosso (referência desconhecida). Precisa de revisão manual.`, 0);
      await fecharEventoPagamento(tx, FORNECEDOR, eventoId, nome);
      return nome;
    });
    req.log?.info({ evento: eventoId, tipo: ev.tipo, resultado }, "Sellorapay webhook");
    res.status(200).json({ received: true, ...(resultado === "duplicado" ? { duplicado: true } : {}) });
  } catch (err) {
    req.log?.error(erroSeguro(err), "Sellorapay webhook: erro interno ao processar");
    res.status(500).json({ error: "Erro interno." });   // a Sellorapay repete; nada ficou marcado (transação revertida)
  }
}
