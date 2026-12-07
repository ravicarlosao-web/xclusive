/**
 * Confirmação autoritativa + aplicação, partilhada pela criação (resposta já «completed»), pelo varredor e por qualquer outro chamador FORA do webhook:
 * GET ao fornecedor (consultar) e, na mesma transação, aplicarPagamento. O webhook faz o mesmo, mas com o registo do evento na mesma transação (rotas/sellorapayWebhook.ts).
 */
import { db } from "@workspace/db";
import { aplicarPagamento, type ResultadoAplicar } from "./aplicar";
import type { PagamentoNormalizado, ProvedorPagamento } from "./tipos";

/** Aplica uma confirmação JÁ obtida do fornecedor (GET). */
export const aplicarConfirmado = (provedor: Pick<ProvedorPagamento, "id">, confirmado: PagamentoNormalizado): Promise<ResultadoAplicar> =>
  db.transaction((tx) => aplicarPagamento(tx, { fornecedor: provedor.id, confirmado }));

/** consultar() + aplicarPagamento. Lança se o GET falhar (o chamador decide: o webhook responde 5xx, o varredor tenta no ciclo seguinte). */
export async function confirmarEAplicar(provedor: ProvedorPagamento, idExterno: string): Promise<{ confirmado: PagamentoNormalizado; resultado: ResultadoAplicar }> {
  const confirmado = await provedor.consultar(idExterno);
  if (confirmado.idExterno !== idExterno) throw new Error("confirmacao_de_outro_pagamento");
  return { confirmado, resultado: await aplicarConfirmado(provedor, confirmado) };
}
