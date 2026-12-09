/**
 * «Cancelar pedido» (carregamento kursiPay ainda pendente, hospedado ou direto): cancelamento LOCAL, pedido pelo próprio dono. A kursiPay não tem API para cancelar, por isso não se fala com ela.
 *
 * Regras de dinheiro (a regra do pagamento tardio mantém-se):
 *  • o carregamento passa a «rejeitado» e o pagamento a «cancelado»; «rejeitado» continua creditável: se a kursiPay confirmar o pagamento DEPOIS, aplicarPagoKursipay credita UMA vez
 *    (valor, moeda, referência, id e ambiente a coincidir; senão fica «em revisão»). Cancelar nunca bloqueia nem duplica um crédito e nunca desfaz um crédito;
 *  • só cancela o dono, e só enquanto o carregamento está «processando»/«pendente» (inclui «em verificação»): o carregamento é bloqueado FOR UPDATE (o mesmo bloqueio do crédito),
 *    por isso um webhook em corrida ou credita primeiro (o cancelamento recebe 409) ou espera e credita a seguir (crédito tardio, uma só vez).
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, topupRequestsTable, kursipayPagamentosTable, auditLogTable } from "@workspace/db";
import { ESTADO_CANCELADO } from "./kursipayCredito";

export const NOTA_CANCELADO = "kursiPay: cancelado pelo utilizador (continua creditável se o pagamento for confirmado depois).";
export type ResultadoCancelar = { ok: true } | { ok: false; http: number; codigo: string; mensagem: string };

export async function cancelarPedidoKursipay(userId: number, topupId: number): Promise<ResultadoCancelar> {
  return db.transaction(async (tx): Promise<ResultadoCancelar> => {
    const [t] = await tx.select({ status: topupRequestsTable.status, userId: topupRequestsTable.userId, metodo: topupRequestsTable.paymentMethod })
      .from(topupRequestsTable).where(eq(topupRequestsTable.id, topupId)).for("update").limit(1);
    // Dono e fornecedor: um pedido de outra pessoa (ou de outro fornecedor) responde como se não existisse.
    if (!t || t.userId !== userId || t.metodo !== "kursipay") return { ok: false, http: 404, codigo: "nao_encontrado", mensagem: "Pedido não encontrado." };
    if (t.status === "aprovado") return { ok: false, http: 409, codigo: "ja_creditado", mensagem: "Este carregamento já foi pago e creditado." };
    if (t.status !== "processando" && t.status !== "pendente") return { ok: false, http: 409, codigo: "ja_tratado", mensagem: "Este pedido já não está pendente." };
    const [p] = await tx.update(kursipayPagamentosTable).set({ estado: ESTADO_CANCELADO, atualizadoEm: new Date() })
      .where(and(eq(kursipayPagamentosTable.topupRequestId, topupId), inArray(kursipayPagamentosTable.estado, ["a_criar", "pending", "em_verificacao"]))).returning({ id: kursipayPagamentosTable.id });
    if (!p) return { ok: false, http: 409, codigo: "ja_tratado", mensagem: "Este pedido já não está pendente." };
    await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoEm: new Date(), notas: NOTA_CANCELADO })
      .where(and(eq(topupRequestsTable.id, topupId), inArray(topupRequestsTable.status, ["processando", "pendente"])));
    await tx.insert(auditLogTable).values({ adminId: userId, action: "kursipay_pedido_cancelado", targetType: "topup", targetId: topupId, details: { origem: "utilizador" } });
    return { ok: true };
  });
}
