/**
 * Webhook da kursiPay: POST /api/webhooks/kursipay (registado em app.ts com o corpo CRU, antes de qualquer express.json, com limite de corpo pequeno).
 *
 *  a) assinatura KursiPay-Signature verificada de forma rígida (lib/kursipay.ts) → senão 400 sem detalhes;   b) envelope validado com um esquema;
 *  c) evento de OUTRO ambiente (data.object.environment ≠ ambiente da chave) → 400 e alerta aos administradores;
 *  d) deduplicação pelo id do evento NA MESMA transação que o processamento (nunca se regista o id e se processa depois); 200 só depois do commit;
 *  e) payment.paid NUNCA credita pelo payload: confirma com GET /v1/payments/:id (chave secreta) o estado, valor, moeda, referência e ambiente contra o NOSSO registo; se o GET falhar, 5xx
 *     (a kursiPay reenvia) e o evento NÃO fica marcado como processado;   f) crédito numa transação com a linha do pedido bloqueada, uma só vez, com auditoria antes/depois e notificação;
 *  g) valor/moeda/referência diferentes, pedido desconhecido, conta inativa ou conta fora da lista de sandbox: NÃO credita, marca para revisão, alerta os administradores, 200;
 *  h) payment.paid depois de o pedido estar expirado/falhado é creditado (o dinheiro entrou);   i) payment.failed e payment.expired marcam o pedido sem mexer no saldo;
 *  j) payment.refunded: NUNCA mexe no saldo (não fazemos reembolsos: é anómalo), regista e alerta os superadmins;   k) payment.created e payout.*: regista e ignora.
 * O interruptor topup_kursipay_ativo controla só a CRIAÇÃO de pagamentos: o webhook processa sempre os pagamentos já existentes. Sem limitador por IP (os IPs de origem não são públicos).
 * Nunca se regista o corpo, os cabeçalhos nem segredos: só ids de evento/pagamento/pedido, o tipo e o resultado.
 */
import type { Request, Response } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, usersTable, topupRequestsTable, kursipayPagamentosTable, kursipayEventosTable, notificationsTable } from "@workspace/db";
import { EnvelopeSchema, KursipayErro, lerConfigKursipay, obterPagamento, verificarAssinatura, type ConfigKursipay, type PagamentoKursipay } from "../lib/kursipay";
import { aplicarPagoKursipay, camposDeCobranca, procurarRegisto, lerComissaoKursipay as lerComissao, ESTADO_EM_VERIFICACAO, ESTADO_CANCELADO, ESTADO_REJEITADO_ADMIN } from "../lib/kursipayCredito";
import { lerSettingsKursipay } from "../lib/kursipayServico";
import { notificarAdmins } from "../lib/takedown";
import { erroSeguro } from "../lib/erroSeguro";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const kz = (v: number) => `${v.toLocaleString("pt-PT")} Kz`;
async function alertarSuperadmins(tx: Tx, mensagem: string, alvoId: number): Promise<void> {
  const sa = await tx.select({ id: usersTable.id }).from(usersTable).where(and(eq(usersTable.role, "superadmin"), eq(usersTable.ativo, true)));
  if (sa.length) await tx.insert(notificationsTable).values(sa.map((a) => ({ destinatarioId: a.id, tipo: "sistema" as const, alvoId, mensagem: mensagem.slice(0, 1000) })));
}

/** Regista o evento (chave única). false = já estava registado (duplicado). */
async function registarEvento(tx: Tx, ev: { id: string; type: string }, pagamentoId: string | null, ambiente: string | null, resultado: string): Promise<boolean> {
  const r = await tx.insert(kursipayEventosTable).values({ eventoId: ev.id, tipo: ev.type.slice(0, 40), kursipayPagamentoId: pagamentoId, ambiente, resultado })
    .onConflictDoNothing().returning({ id: kursipayEventosTable.eventoId });
  return r.length === 1;
}

export async function kursipayWebhookHandler(req: Request, res: Response): Promise<void> {
  const cfg = lerConfigKursipay();
  if (!cfg) { req.log?.error({ codigo: "kursipay_config" }, "kursiPay webhook recusado: configuração em falta ou inválida."); res.status(503).json({ error: "Webhook não configurado." }); return; }
  const rejeitar = (motivo: string) => { req.log?.warn({ codigo: "kursipay_webhook_recusado", motivo }, "kursiPay webhook recusado"); res.status(400).json({ error: "Pedido inválido." }); };

  // a) assinatura sobre o corpo CRU (sem corpo cru não há assinatura possível)
  const raw: unknown = req.body;
  if (!Buffer.isBuffer(raw) || raw.length === 0) return rejeitar("corpo");
  if (!verificarAssinatura(raw, req.headers["kursipay-signature"], cfg.segredoWebhook)) return rejeitar("assinatura");

  // b) envelope
  let json: unknown; try { json = JSON.parse(raw.toString("utf8")); } catch { return rejeitar("json"); }
  const parsed = EnvelopeSchema.safeParse(json); if (!parsed.success) return rejeitar("envelope");
  const ev = parsed.data; const obj = ev.data.object;

  // c) ambiente incoerente (nos dois sentidos): nunca se processa; alerta
  if (obj.environment !== undefined && obj.environment !== cfg.ambiente) {
    req.log?.warn({ codigo: "kursipay_ambiente_incoerente" }, "kursiPay webhook: evento de outro ambiente recusado");
    try { await db.transaction(async (tx) => { await notificarAdmins(tx, `kursiPay: recebido um evento do ambiente «${obj.environment}» (o servidor está em «${cfg.ambiente}»). Foi recusado e não creditou nada. Confirma a configuração do webhook na kursiPay.`, 0); }); } catch { /* sem alerta, a recusa mantém-se */ }
    res.status(400).json({ error: "Pedido inválido." }); return;
  }

  try {
    // Duplicado já processado: 200 sem trabalho (a deduplicação final é a da transação).
    const [dup] = await db.select({ id: kursipayEventosTable.eventoId }).from(kursipayEventosTable).where(eq(kursipayEventosTable.eventoId, ev.id)).limit(1);
    if (dup) { res.status(200).json({ received: true, duplicado: true }); return; }

    const tipo = ev.type;
    if (tipo === "payment.paid") { await processarPago(req, res, cfg, ev, obj.id); return; }

    // payment.created: a kursiPay CRIOU o pagamento. Se a nossa criação ficou ambígua (sem id gravado) liga-se o id pela referência, mas só depois de a confirmação (GET) coincidir com o nosso pedido; sem confirmação, só regista.
    let criado: PagamentoKursipay | null = null;
    if (tipo === "payment.created") { try { criado = await obterPagamento(cfg, obj.id); } catch { criado = null; } }
    const resultado = await db.transaction(async (tx) => {
      const pagId = tipo.startsWith("payment.") ? obj.id : null;
      if (!(await registarEvento(tx, ev, pagId, obj.environment ?? null, "processado"))) return "duplicado";
      if (tipo === "payment.created" && criado && criado.id === obj.id) {
        const reg = await procurarRegisto(tx, criado.id, criado.externalReference ?? null);
        const confere = !!reg && reg.kursipayId === null && criado.amount.amount === reg.valorCentimos && criado.amount.currency === reg.moeda && criado.environment === cfg.ambiente && reg.ambiente === cfg.ambiente && criado.externalReference === reg.reference;
        if (reg && confere) {
          // só liga o id; «em verificação» passa a «pending» (o utilizador já pode pagar/aprovar); o estado de um pedido já fechado localmente não se mexe (o pagamento tardio credita-o se for pago)
          await tx.update(kursipayPagamentosTable).set({ kursipayId: criado.id, ...(reg.estado === ESTADO_EM_VERIFICACAO ? { estado: "pending" } : {}), ...camposDeCobranca(criado, reg.modo, reg.metodo), atualizadoEm: new Date() })
            .where(and(eq(kursipayPagamentosTable.id, reg.id), sql`${kursipayPagamentosTable.kursipayId} IS NULL`));
          await tx.update(kursipayEventosTable).set({ resultado: "created_ligado" }).where(eq(kursipayEventosTable.eventoId, ev.id));
          return "created_ligado";
        }
      }
      if (tipo === "payment.created" || tipo.startsWith("payout.") || !["payment.failed", "payment.expired", "payment.refunded"].includes(tipo)) {
        await tx.update(kursipayEventosTable).set({ resultado: tipo === "payment.created" ? "ignorado_created" : tipo.startsWith("payout.") ? "ignorado_payout" : "ignorado_tipo" }).where(eq(kursipayEventosTable.eventoId, ev.id));
        return "ignorado";
      }
      const extRef = typeof obj.externalReference === "string" ? obj.externalReference : null;
      const reg = await procurarRegisto(tx, obj.id, extRef);
      if (tipo === "payment.refunded") {
        // NUNCA mexe no saldo: não fazemos reembolsos, por isso é anómalo. Regista e alerta os superadmins.
        if (reg) await tx.update(kursipayPagamentosTable).set({ estado: "refunded", atualizadoEm: new Date() }).where(eq(kursipayPagamentosTable.id, reg.id));
        await alertarSuperadmins(tx, `kursiPay: o pagamento ${obj.id}${reg ? ` (carregamento #${reg.topupRequestId})` : " (desconhecido)"} foi REEMBOLSADO na kursiPay. Nós não fazemos reembolsos: é anómalo. O saldo NÃO foi alterado; verifica o que se passou.`, reg?.topupRequestId ?? 0);
        await tx.update(kursipayEventosTable).set({ resultado: "refunded_alerta" }).where(eq(kursipayEventosTable.eventoId, ev.id));
        return "refunded";
      }
      // failed / expired: marca o pedido, sem mexer no saldo (e nunca desfaz um carregamento já creditado)
      if (!reg) { await tx.update(kursipayEventosTable).set({ resultado: "desconhecido" }).where(eq(kursipayEventosTable.eventoId, ev.id)); return "desconhecido"; }
      const novo = tipo === "payment.failed" ? "failed" : "expired";
      await tx.select({ id: topupRequestsTable.id }).from(topupRequestsTable).where(eq(topupRequestsTable.id, reg.topupRequestId)).for("update");
      await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoEm: new Date(), notas: `kursiPay: pagamento ${novo === "failed" ? "recusado" : "expirado"}.` }).where(and(eq(topupRequestsTable.id, reg.topupRequestId), eq(topupRequestsTable.status, "processando")));
      await tx.update(kursipayPagamentosTable).set({ estado: novo, atualizadoEm: new Date() }).where(and(eq(kursipayPagamentosTable.id, reg.id), sql`${kursipayPagamentosTable.estado} NOT IN ('paid', ${ESTADO_CANCELADO}, ${ESTADO_REJEITADO_ADMIN})`));
      return novo;
    });
    req.log?.info({ evento: ev.id, tipo, resultado }, "kursiPay webhook");
    res.status(200).json({ received: true });
  } catch (err) {
    req.log?.error(erroSeguro(err), "kursiPay webhook: erro interno ao processar");
    res.status(500).json({ error: "Erro interno." });   // a kursiPay reenvia; nada ficou marcado (transação revertida)
  }
}

/** Comissão do pagamento (só o que a confirmação devolve): vive agora em lib/kursipayCredito.ts; re-exportada aqui para quem já a importava deste ficheiro. */
export const lerComissaoKursipay = lerComissao;

async function processarPago(req: Request, res: Response, cfg: ConfigKursipay, ev: { id: string; type: string }, payId: string): Promise<void> {
  // e) confirmação autoritativa. Falha (rede, 5xx, id inexistente…) → 5xx e o evento NÃO fica registado: a kursiPay reenvia.
  let conf: PagamentoKursipay;
  try { conf = await obterPagamento(cfg, payId); }
  catch (e) { const k = e instanceof KursipayErro ? e : null; req.log?.warn({ codigo: "kursipay_confirmacao_falhou", evento: ev.id, motivo: k?.codigo ?? "desconhecido", httpKursipay: k?.http ?? 0, campos: k?.campos }, "kursiPay webhook: não foi possível confirmar o pagamento: nada processado"); res.status(502).json({ error: "Não foi possível confirmar o pagamento." }); return; }
  if (conf.id !== payId) { req.log?.warn({ codigo: "kursipay_confirmacao_incoerente", evento: ev.id, motivo: "id_diferente" }, "kursiPay webhook: confirmação de outro pagamento"); res.status(502).json({ error: "Confirmação inválida." }); return; }
  if (conf.status !== "paid") { req.log?.warn({ codigo: "kursipay_nao_pago", evento: ev.id }, "kursiPay webhook: o payload diz «paid» mas a kursiPay não confirma: sem crédito"); res.status(409).json({ error: "Pagamento ainda não confirmado." }); return; }

  const settings = await lerSettingsKursipay();
  const resultado = await db.transaction(async (tx) => {
    // d) deduplicação NA MESMA transação que o crédito
    if (!(await registarEvento(tx, ev, payId, conf.environment, "processado"))) return { r: "duplicado" as const };
    const fechar = async (r: string) => { await tx.update(kursipayEventosTable).set({ resultado: r }).where(eq(kursipayEventosTable.eventoId, ev.id)); };
    // f/g/h) crédito, pagamento tardio e revisões: ver lib/kursipayCredito.ts (a mesma regra para o webhook e o varredor)
    const r = await aplicarPagoKursipay(tx, cfg, settings, conf, { eventoId: ev.id, origem: "webhook", fechar });
    return { r: r.r };
  });
  req.log?.info({ evento: ev.id, tipo: ev.type, resultado: resultado.r }, "kursiPay webhook");
  res.status(200).json({ received: true, ...(resultado.r === "duplicado" ? { duplicado: true } : {}) });
}
