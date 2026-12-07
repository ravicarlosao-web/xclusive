/**
 * «Cancelar pedido» (carregamento Sellorapay ainda pendente): cancelamento LOCAL, pedido pelo próprio utilizador. A Sellorapay não tem API para cancelar, por isso não se fala com ela.
 *
 * Regras de dinheiro (a regra do pagamento tardio mantém-se):
 *  • o carregamento passa a «rejeitado» e o registo do pagamento a «failed» (motivo `cancelado_pelo_utilizador`), exatamente como o fecho local do varredor (`sem_pagamento_no_fornecedor`);
 *  • «rejeitado» continua creditável: se a Sellorapay confirmar o pagamento DEPOIS (webhook ou varredor), aplicarPagamento credita UMA vez se valor, referência, moeda e livemode coincidirem
 *    (senão fica em revisao_manual). O cancelamento local nunca bloqueia esse crédito, nunca credita e nunca desfaz um crédito;
 *  • só cancela quem é dono do pedido e só enquanto o carregamento está «processando» e o pagamento «a_criar»/«pending»: o carregamento é bloqueado FOR UPDATE (o mesmo bloqueio que
 *    aplicarPagamento usa), por isso um webhook em corrida ou credita primeiro (e o cancelamento recebe 409) ou espera e credita a seguir (crédito tardio, uma só vez).
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, topupRequestsTable, pagamentosExternosTable } from "@workspace/db";

export const MOTIVO_CANCELADO = "cancelado_pelo_utilizador";
export const NOTA_CANCELADO = "Sellorapay: cancelado pelo utilizador (continua creditável se o pagamento for confirmado depois).";

export type ResultadoCancelar = { ok: true } | { ok: false; http: number; codigo: string; mensagem: string };

export async function cancelarPedidoSellorapay(userId: number, topupId: number): Promise<ResultadoCancelar> {
  return db.transaction(async (tx): Promise<ResultadoCancelar> => {
    const [t] = await tx.select({ status: topupRequestsTable.status, userId: topupRequestsTable.userId, fornecedor: topupRequestsTable.paymentMethod })
      .from(topupRequestsTable).where(eq(topupRequestsTable.id, topupId)).for("update").limit(1);
    // Dono e fornecedor: um pedido de outra pessoa (ou da kursiPay) responde como se não existisse.
    if (!t || t.userId !== userId || t.fornecedor !== "sellorapay") return { ok: false, http: 404, codigo: "nao_encontrado", mensagem: "Pedido não encontrado." };
    if (t.status === "aprovado") return { ok: false, http: 409, codigo: "ja_creditado", mensagem: "Este carregamento já foi pago e creditado." };
    if (t.status !== "processando") return { ok: false, http: 409, codigo: "ja_tratado", mensagem: "Este pedido já não está pendente." };
    const [p] = await tx.update(pagamentosExternosTable).set({ estado: "failed", motivoRevisao: MOTIVO_CANCELADO, atualizadoEm: new Date() })
      .where(and(eq(pagamentosExternosTable.topupRequestId, topupId), eq(pagamentosExternosTable.fornecedor, "sellorapay"), inArray(pagamentosExternosTable.estado, ["a_criar", "pending"]))).returning({ id: pagamentosExternosTable.id });
    if (!p) return { ok: false, http: 409, codigo: "ja_tratado", mensagem: "Este pedido já não está pendente." };
    await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoEm: new Date(), notas: NOTA_CANCELADO })
      .where(and(eq(topupRequestsTable.id, topupId), eq(topupRequestsTable.status, "processando")));
    return { ok: true };
  });
}
