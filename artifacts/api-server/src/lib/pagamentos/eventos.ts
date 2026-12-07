/**
 * Deduplicação dos webhooks dos fornecedores novos: a chave única (fornecedor, evento_id) de pagamento_eventos.
 * O chamador regista o evento NA MESMA transação que o processamento (aplicarPagamento): nunca se regista o id e se processa depois; o 2xx ao fornecedor só vai depois do commit.
 */
import { and, eq } from "drizzle-orm";
import { pagamentoEventosTable } from "@workspace/db";
import type { db } from "@workspace/db";
import type { FornecedorId } from "./tipos";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Regista o evento. false = já estava registado (repetição: não processar de novo). */
export async function registarEventoPagamento(tx: Tx, ev: { fornecedor: FornecedorId; eventoId: string; tipo: string; idExterno: string | null; resultado: string }): Promise<boolean> {
  const r = await tx.insert(pagamentoEventosTable).values({ fornecedor: ev.fornecedor, eventoId: ev.eventoId.slice(0, 100), tipo: ev.tipo.slice(0, 40), idExterno: ev.idExterno ? ev.idExterno.slice(0, 100) : null, resultado: ev.resultado.slice(0, 40) })
    .onConflictDoNothing().returning({ id: pagamentoEventosTable.id });
  return r.length === 1;
}

/** Atualiza o resultado de um evento já registado (na mesma transação). */
export async function fecharEventoPagamento(tx: Tx, fornecedor: FornecedorId, eventoId: string, resultado: string): Promise<void> {
  await tx.update(pagamentoEventosTable).set({ resultado: resultado.slice(0, 40) }).where(and(eq(pagamentoEventosTable.fornecedor, fornecedor), eq(pagamentoEventosTable.eventoId, eventoId)));
}
