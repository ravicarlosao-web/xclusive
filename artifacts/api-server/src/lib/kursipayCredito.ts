/**
 * Aplicação da confirmação de um pagamento kursiPay (estado «paid» CONFIRMADO por GET) ao nosso carregamento: o crédito, a regra do pagamento tardio e os casos que vão para revisão.
 * Usada pelo webhook (payment.paid), pelo varredor da kursiPay e (a reconfirmação) pela ferramenta «a rever» do admin. A confirmação por GET e a deduplicação por id de evento ficam FORA daqui
 * (no webhook): esta função corre DENTRO da transação do chamador e só recebe uma confirmação já autoritativa.
 *
 * REGRA DO PAGAMENTO TARDIO (igual à da Sellorapay): se a kursiPay confirma «paid» com o mesmo id (ou, se ainda não o tínhamos, a MESMA referência nossa), moeda AOA, o mesmo valor e o ambiente do servidor,
 * o saldo é creditado UMA vez qualquer que seja o estado local do carregamento: em curso (processando/pendente), dado como falhado, cancelado ou expirado (rejeitado), ou em revisão manual.
 *  • «sem id registado» (a criação ficou ambígua e nunca gravámos o id) JÁ NÃO é motivo de revisão: o id liga-se pela referência e credita-se na mesma;
 *  • valor, moeda, referência, ambiente ou id diferentes → NÃO credita: «em revisão» com o motivo na auditoria (ação kursipay_revisao) e alerta aos administradores;
 *  • um pedido REJEITADO por um superadmin na ferramenta «a rever» (estado do pagamento «rejeitado_admin») nunca é creditado por esta via: a decisão humana é final.
 * O crédito é feito por creditarCarregamento (carregamento e conta bloqueados FOR UPDATE, reclamação atómica UPDATE … WHERE status IN (…) RETURNING): corridas, duplicados e reenvios creditam no máximo UMA vez.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, topupRequestsTable, kursipayPagamentosTable, auditLogTable } from "@workspace/db";
import { creditarCarregamento } from "./creditarCarregamento";
import { notificarAdmins, notificarSistema } from "./takedown";
import { detalhesReferencia, urlCheckout, type ConfigKursipay, type PagamentoKursipay } from "./kursipay";
import { telefoneMascarado, type SettingsKursipay } from "./kursipayServico";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const kz = (v: number) => `${v.toLocaleString("pt-PT")} Kz`;

/** Estados do carregamento em que ainda se pode creditar (qualquer estado não creditado): em curso, rejeitado (falhado, cancelado ou expirado) e em revisão. */
export const CREDITAVEIS = ["processando", "pendente", "rejeitado", "revisao_manual"];
/** Estado do pagamento depois de um superadmin REJEITAR na ferramenta «a rever»: decisão final (o webhook e o varredor não voltam a creditar). */
export const ESTADO_REJEITADO_ADMIN = "rejeitado_admin";
/** Estado do pagamento cuja criação ficou ambígua (tempo limite, 409, 5xx…): resolve-se por webhook, consulta e varredor. */
export const ESTADO_EM_VERIFICACAO = "em_verificacao";
export const ESTADO_CANCELADO = "cancelado";
export const ACAO_REVISAO = "kursipay_revisao";

export type Linha = { id: number; topupRequestId: number; userId: number; kursipayId: string | null; ambiente: string; valorCentimos: number; moeda: string; estado: string; reference: string; checkoutUrl: string | null; modo: string; metodo: string | null };

/** O registo do nosso pagamento: pelo id da kursiPay; senão pela NOSSA referência (o id nunca foi gravado: criação ambígua) — em qualquer estado do pedido. */
export async function procurarRegisto(tx: Tx, payId: string, externalReference?: string | null): Promise<Linha | null> {
  const base = () => tx.select({ id: kursipayPagamentosTable.id, topupRequestId: kursipayPagamentosTable.topupRequestId, userId: kursipayPagamentosTable.userId, kursipayId: kursipayPagamentosTable.kursipayId, ambiente: kursipayPagamentosTable.ambiente, valorCentimos: kursipayPagamentosTable.valorCentimos, moeda: kursipayPagamentosTable.moeda, estado: kursipayPagamentosTable.estado, reference: topupRequestsTable.reference, checkoutUrl: kursipayPagamentosTable.checkoutUrl, modo: kursipayPagamentosTable.modo, metodo: kursipayPagamentosTable.metodo })
    .from(kursipayPagamentosTable).innerJoin(topupRequestsTable, eq(topupRequestsTable.id, kursipayPagamentosTable.topupRequestId));
  const [porId] = await base().where(eq(kursipayPagamentosTable.kursipayId, payId)).limit(1);
  if (porId) return porId;
  if (typeof externalReference === "string" && /^XCL-[A-Z0-9]{8}$/.test(externalReference)) {
    const [porRef] = await base().where(and(eq(topupRequestsTable.reference, externalReference), eq(topupRequestsTable.paymentMethod, "kursipay"))).limit(1);
    if (porRef) return porRef;
  }
  return null;
}

const centavosKz = (v: unknown): string | null => {
  const o = v !== null && typeof v === "object" ? (v as { amount?: unknown; currency?: unknown }) : null;
  return o && typeof o.amount === "number" && Number.isSafeInteger(o.amount) && o.amount >= 0 && (o.currency === undefined || o.currency === "AOA") ? (o.amount / 100).toFixed(2) : null;
};
/** Comissão do pagamento, SÓ se a confirmação (GET) a devolver (fee/net em centavos e, opcionalmente, a percentagem). Nunca se estima nem se calcula. Guarda-se em Kz com 2 casas. */
export function lerComissaoKursipay(conf: object): { taxaFee: string | null; valorNet: string | null; taxaPercent: string | null } {
  const c = conf as Record<string, unknown>;
  const p = c["feePercent"] ?? c["fee_percent"];
  return { taxaFee: centavosKz(c["fee"]), valorNet: centavosKz(c["net"]), taxaPercent: typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 100 ? p.toFixed(2) : null };
}

/** O que o utilizador precisa para pagar, quando o id só se liga DEPOIS (criação ambígua): o URL do checkout (hospedado) ou a entidade/referência e o telefone mascarado (direto). Só o que a kursiPay devolveu. */
export function camposDeCobranca(conf: PagamentoKursipay, modo: string, metodo: string | null): Partial<typeof kursipayPagamentosTable.$inferInsert> {
  if (modo === "hospedado") { const url = urlCheckout(conf.checkoutUrl, conf.id); return url ? { checkoutUrl: url } : {}; }
  if (metodo === "reference") { const d = detalhesReferencia(conf); return d ? { entidade: d.entity, referencia: d.reference, validaAte: new Date(d.dueAt) } : {}; }
  if (metodo === "multicaixa_express") { const t = telefoneMascarado(conf.methodDetails); return t ? { telefoneMascarado: t } : {}; }
  return {};
}

export type ResultadoPago = { r: "creditado" | "ja_processado" | "revisao" | "desconhecido"; topupId?: number; userId?: number; valor?: number; motivo?: string };

/**
 * `conf` TEM de ser a confirmação autoritativa (GET) e estar «paid». `fechar` regista o resultado no evento de webhook (no varredor não há evento). Devolve o que aconteceu.
 */
export async function aplicarPagoKursipay(tx: Tx, cfg: ConfigKursipay, settings: Pick<SettingsKursipay, "sandboxIds">, conf: PagamentoKursipay,
  opc: { eventoId?: string | null; origem: "webhook" | "varredor"; fechar?: (resultado: string) => Promise<void> }): Promise<ResultadoPago> {
  const payId = conf.id;
  const fechar = opc.fechar ?? (async () => {});
  const reg = await procurarRegisto(tx, payId, conf.externalReference ?? null);

  // Casos em que NÃO se credita: «em revisão» com o motivo na auditoria + alerta aos administradores. A coluna do motivo não existe (sem migração): o motivo vai para a auditoria.
  const revisao = async (motivo: string, regRev: Linha | null): Promise<ResultadoPago> => {
    if (regRev) {
      await tx.select({ id: topupRequestsTable.id }).from(topupRequestsTable).where(eq(topupRequestsTable.id, regRev.topupRequestId)).for("update");
      await tx.update(topupRequestsTable).set({ status: "revisao_manual", processadoEm: new Date(), notas: `kursiPay: pagamento confirmado mas NÃO creditado (${motivo}). Tratar manualmente.` }).where(and(eq(topupRequestsTable.id, regRev.topupRequestId), inArray(topupRequestsTable.status, CREDITAVEIS)));
      await tx.update(kursipayPagamentosTable).set({ estado: "revisao", kursipayId: regRev.kursipayId ?? payId, atualizadoEm: new Date() }).where(and(eq(kursipayPagamentosTable.id, regRev.id), sql`${kursipayPagamentosTable.estado} <> ${ESTADO_REJEITADO_ADMIN}`));
      await tx.insert(auditLogTable).values({ adminId: regRev.userId, action: ACAO_REVISAO, targetType: "topup", targetId: regRev.topupRequestId,
        details: { motivo, kursipayId: payId, evento: opc.eventoId ?? null, origem: opc.origem, valorCentimosPago: conf.amount.amount, valorCentimosNosso: regRev.valorCentimos, moeda: conf.amount.currency, ambiente: conf.environment } });
    }
    await notificarAdmins(tx, `kursiPay: pagamento ${payId} confirmado mas NÃO creditado (${motivo})${regRev ? ` — carregamento #${regRev.topupRequestId}` : ""}. Precisa de revisão manual.`, regRev?.topupRequestId ?? 0);
    await fechar(`revisao_${motivo}`.slice(0, 30));
    return { r: "revisao", motivo, ...(regRev ? { topupId: regRev.topupRequestId } : {}) };
  };

  if (!reg) return revisao("pedido_desconhecido", null);
  // Decisão final de um superadmin (rejeitado na ferramenta «a rever»): nunca se credita por esta via.
  if (reg.estado === ESTADO_REJEITADO_ADMIN) { await fechar("rejeitado_pelo_admin"); return { r: "ja_processado", topupId: reg.topupRequestId }; }
  // Um id DIFERENTE do já ligado ao nosso pedido: dois pagamentos para o mesmo carregamento. Nunca se credita sozinho.
  if (reg.kursipayId !== null && reg.kursipayId !== payId) return revisao("id_diferente", reg);
  if (conf.amount.currency !== "AOA" || reg.moeda !== "AOA") return revisao("moeda_diferente", reg);
  if (conf.amount.amount !== reg.valorCentimos) return revisao("valor_diferente", reg);
  if (conf.externalReference !== reg.reference) return revisao("referencia_diferente", reg);
  if (conf.environment !== cfg.ambiente || reg.ambiente !== cfg.ambiente) return revisao("ambiente_diferente", reg);
  // Proteção do sandbox: um pagamento de teste só credita contas da lista (nunca saldo real a um utilizador comum).
  if (cfg.ambiente === "sandbox" && !settings.sandboxIds.includes(reg.userId)) return revisao("sandbox_fora_da_lista", reg);

  const topupId = reg.topupRequestId;
  const credito = await creditarCarregamento(tx, { topupId, estadosEmCurso: CREDITAVEIS,
    notaCreditado: `Creditado automaticamente via kursiPay${cfg.ambiente === "sandbox" ? " (SANDBOX)" : ""} (estado confirmado na kursiPay).`,
    notaContaInativa: "Pagamento confirmado na kursiPay, mas a conta está inativa: NÃO creditado. Tratar manualmente." });
  if (credito.estado === "ja_processado") { await fechar("ja_processado"); return { r: "ja_processado", topupId }; }
  await tx.update(kursipayPagamentosTable).set({ estado: credito.estado === "creditado" ? "paid" : "revisao", kursipayId: reg.kursipayId ?? payId, pagoEm: new Date(), atualizadoEm: new Date() }).where(eq(kursipayPagamentosTable.id, reg.id));
  if (credito.estado === "revisao_manual") {
    await tx.insert(auditLogTable).values({ adminId: credito.userId, action: ACAO_REVISAO, targetType: "topup", targetId: topupId, details: { motivo: "conta_inativa", kursipayId: payId, evento: opc.eventoId ?? null, origem: opc.origem } });
    await notificarAdmins(tx, `kursiPay: pagamento ${payId} confirmado mas a conta do carregamento #${topupId} está inativa: NÃO creditado. Precisa de revisão manual.`, topupId);
    await fechar("revisao_conta_inativa"); return { r: "revisao", motivo: "conta_inativa", topupId };
  }
  // Origem e comissão no pedido (só agora, depois de creditado; só o que a kursiPay devolveu).
  const taxa = lerComissaoKursipay(conf);
  await tx.update(topupRequestsTable).set({ fornecedor: "kursipay", ...(taxa.taxaFee !== null ? { taxaFee: taxa.taxaFee } : {}), ...(taxa.valorNet !== null ? { valorNet: taxa.valorNet } : {}), ...(taxa.taxaPercent !== null ? { taxaPercent: taxa.taxaPercent } : {}) })
    .where(eq(topupRequestsTable.id, topupId));
  // Auditoria (antes/depois; o crédito de sandbox fica marcado como tal) e notificação, na MESMA transação. admin_id guarda o utilizador creditado (coluna obrigatória).
  await tx.insert(auditLogTable).values({ adminId: credito.userId, action: "kursipay_creditado", targetType: "topup", targetId: topupId,
    details: { before: { saldo: credito.saldoAntes }, after: { saldo: credito.saldoDepois }, valor: credito.valor, ambiente: cfg.ambiente, sandbox: cfg.ambiente === "sandbox", kursipayId: payId, evento: opc.eventoId ?? null, origem: opc.origem, fornecedor: "kursipay",
      ...(reg.kursipayId === null ? { idLigadoPelaReferencia: true } : {}), ...(reg.estado !== "pending" ? { estadoLocalAntes: reg.estado } : {}),
      ...(taxa.taxaFee !== null ? { fee: Number(taxa.taxaFee) } : {}), ...(taxa.valorNet !== null ? { net: Number(taxa.valorNet) } : {}) } });
  await notificarSistema(tx, credito.userId, `O teu carregamento de ${kz(credito.valor)} foi creditado. O saldo já está na tua carteira.`);
  await fechar("creditado");
  return { r: "creditado", topupId, userId: credito.userId, valor: credito.valor };
}
