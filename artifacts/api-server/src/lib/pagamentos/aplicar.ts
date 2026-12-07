/**
 * aplicarPagamento: a ÚNICA função que transforma a confirmação de um pagamento de um fornecedor NOVO (Sellorapay) num crédito de saldo.
 * NÃO é usada pela kursiPay atual (o webhook, o crédito e o ecrã da kursiPay continuam exatamente como estavam): a regra tardia, mais permissiva, só vale para os fornecedores novos.
 *
 * Entrada: `confirmado` TEM de vir de `ProvedorPagamento.consultar()` (GET autoritativo ao fornecedor), nunca do corpo de um webhook. Corre DENTRO da transação do chamador
 * (o webhook ou o varredor), que regista o evento (registarEventoPagamento) na MESMA transação; 200 ao fornecedor só depois do commit.
 *
 * Regra do pagamento tardio: quando o fornecedor confirma `completed`, o saldo é creditado UMA vez qualquer que seja o estado local do carregamento
 * (processando, rejeitado — falhado ou expirado — ou a_criar), desde que o valor E a nossa referência coincidam com o nosso registo.
 * Se o valor ou a referência diferirem, NÃO se credita sozinho: o carregamento passa a «revisao_manual» com o motivo (valor_diferente | referencia_diferente) e os admins são avisados.
 *
 * Garantias de dinheiro:
 *  • o carregamento (e depois a conta) bloqueiam-se FOR UPDATE antes de ler ou mexer em nada;
 *  • o crédito é feito por creditarCarregamento, tal e qual (reclamação atómica UPDATE … WHERE status IN (…) RETURNING; o valor creditado vem SEMPRE da linha do carregamento, nunca do fornecedor);
 *  • a chave única (fornecedor, id_externo) liga um pagamento do fornecedor a UM só carregamento;
 *  • o crédito é pelo valor BRUTO; fee, net e fee_percent só se registam (nunca se descontam: a xclusive absorve a taxa) e só os que o fornecedor reportar (nunca calculados por nós).
 * Um 23505 (violação da chave única) propaga-se: a transação do chamador reverte-se e o fornecedor reenvia.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { auditLogTable, pagamentosExternosTable, topupRequestsTable } from "@workspace/db";
import type { db } from "@workspace/db";
import { creditarCarregamento } from "../creditarCarregamento";
import { notificarAdmins, notificarSistema } from "../takedown";
import type { EstadoPagamento, FornecedorId, PagamentoNormalizado } from "./tipos";
import { centimosParaTexto, kzParaCentimos } from "./valores";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Estados do CARREGAMENTO (topup_requests.status) em que ainda se pode creditar: em curso, dado como falhado/expirado (rejeitado) ou ainda por criar. */
export const ESTADOS_CREDITAVEIS = ["processando", "rejeitado", "a_criar"] as const;
/** Estados do carregamento em que uma falha/expiração do fornecedor ainda o pode fechar (nunca se desfaz um crédito nem uma revisão). */
const ESTADOS_FECHAVEIS = ["processando", "a_criar"];

export type MotivoRevisao = "valor_diferente" | "referencia_diferente" | "id_externo_diferente" | "conta_inativa" | "livemode_falso" | "moeda_diferente";

export interface EntradaAplicar {
  fornecedor: FornecedorId;
  /** A confirmação AUTORITATIVA do fornecedor (consultar()). */
  confirmado: PagamentoNormalizado;
  /** Id do evento de webhook que originou isto (só para a auditoria); ausente se vier do varredor. */
  eventoId?: string;
}

export type ResultadoAplicar =
  | { resultado: "creditado"; topupId: number; userId: number; valor: number; saldoAntes: number; saldoDepois: number }
  | { resultado: "revisao"; topupId: number; motivo: MotivoRevisao }
  | { resultado: "ja_processado"; topupId: number }
  | { resultado: "atualizado"; topupId: number; estado: EstadoPagamento }
  | { resultado: "desconhecido" };

const kz = (v: number): string => `${v.toLocaleString("pt-PT")} Kz`;
const NOME: Record<FornecedorId, string> = { kursipay: "kursiPay", sellorapay: "Sellorapay" };
const aCentimos = (v: unknown): number | null => (v === undefined ? null : kzParaCentimos(v));
const percentOuNull = (v: unknown): string | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v.toFixed(2) : null);

interface Linha { id: number; topupId: number; userId: number; idExterno: string | null; estado: string; valorCentimos: number; motivoRevisao: string | null }

/** Localiza o registo do pagamento: pelo id do fornecedor; senão pela NOSSA referência (o id ainda não estava gravado: ex. a resposta à criação perdeu-se). */
async function localizar(tx: Tx, fornecedor: FornecedorId, c: PagamentoNormalizado): Promise<Linha | null> {
  const campos = { id: pagamentosExternosTable.id, topupId: pagamentosExternosTable.topupRequestId, userId: pagamentosExternosTable.userId, idExterno: pagamentosExternosTable.idExterno,
    estado: pagamentosExternosTable.estado, valorCentimos: pagamentosExternosTable.valorCentimos, motivoRevisao: pagamentosExternosTable.motivoRevisao };
  const [porId] = await tx.select(campos).from(pagamentosExternosTable).where(and(eq(pagamentosExternosTable.fornecedor, fornecedor), eq(pagamentosExternosTable.idExterno, c.idExterno))).limit(1);
  if (porId) return porId;
  if (typeof c.referencia === "string" && /^XCL-[A-Z0-9]{8}$/.test(c.referencia)) {
    const [porRef] = await tx.select(campos).from(pagamentosExternosTable)
      .innerJoin(topupRequestsTable, eq(topupRequestsTable.id, pagamentosExternosTable.topupRequestId))
      .where(and(eq(pagamentosExternosTable.fornecedor, fornecedor), eq(topupRequestsTable.reference, c.referencia))).limit(1);
    if (porRef) return porRef;
  }
  return null;
}

export async function aplicarPagamento(tx: Tx, e: EntradaAplicar): Promise<ResultadoAplicar> {
  const { fornecedor, confirmado: c } = e;
  const reg = await localizar(tx, fornecedor, c);
  if (!reg) return { resultado: "desconhecido" };   // sem registo nosso: o chamador alerta os admins (nada se mexe)

  // 1. Bloqueia o carregamento ANTES de ler o seu estado (e, mais abaixo, creditarCarregamento bloqueia a conta).
  const [pedido] = await tx.select({ userId: topupRequestsTable.userId, status: topupRequestsTable.status, amount: topupRequestsTable.amount, reference: topupRequestsTable.reference })
    .from(topupRequestsTable).where(eq(topupRequestsTable.id, reg.topupId)).for("update").limit(1);
  if (!pedido) return { resultado: "desconhecido" };
  // Já tratado por esta via (crédito ou revisão): uma repetição não faz nada. O estado relê-se DEPOIS do bloqueio (o que se leu antes pode já estar velho se outro chamador acabou de creditar).
  const [atual] = await tx.select({ estado: pagamentosExternosTable.estado }).from(pagamentosExternosTable).where(eq(pagamentosExternosTable.id, reg.id)).limit(1);
  if (atual && (atual.estado === "completed" || atual.estado === "revisao")) return { resultado: "ja_processado", topupId: reg.topupId };

  const agora = new Date();
  // 2. Estados que não são «pago»: só se atualiza o registo (e fecha o carregamento em curso); NUNCA se mexe no saldo nem se desfaz um crédito.
  if (c.estado !== "completed") {
    if (reg.idExterno === null) await tx.update(pagamentosExternosTable).set({ idExterno: c.idExterno }).where(and(eq(pagamentosExternosTable.id, reg.id), sql`${pagamentosExternosTable.idExterno} IS NULL`));
    if (c.estado === "pending") {
      await tx.update(pagamentosExternosTable).set({ estado: sql`CASE WHEN ${pagamentosExternosTable.estado} = 'a_criar' THEN 'pending' ELSE ${pagamentosExternosTable.estado} END`, estadoFornecedor: "pending", atualizadoEm: agora })
        .where(eq(pagamentosExternosTable.id, reg.id));
    } else {
      await tx.update(pagamentosExternosTable).set({ estado: c.estado, estadoFornecedor: c.estado, atualizadoEm: agora }).where(eq(pagamentosExternosTable.id, reg.id));
      await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoEm: agora, notas: `${NOME[fornecedor]}: pagamento ${c.estado === "failed" ? "recusado" : "expirado"}.` })
        .where(and(eq(topupRequestsTable.id, reg.topupId), inArray(topupRequestsTable.status, ESTADOS_FECHAVEIS)));
    }
    return { resultado: "atualizado", topupId: reg.topupId, estado: c.estado };
  }

  // 3. «Pago»: regista a taxa que o fornecedor reporta (nunca calculada por nós) e liga o id do fornecedor ao registo.
  const feeC = aCentimos(c.fee), netC = aCentimos(c.net), pct = percentOuNull(c.feePercent);
  const dadosTaxa = { feeCentimos: feeC, netCentimos: netC, feePercent: pct };
  const taxaNoPedido = { fornecedor, taxaFee: feeC === null ? null : centimosParaTexto(feeC), valorNet: netC === null ? null : centimosParaTexto(netC), taxaPercent: pct };
  const ligar = reg.idExterno === null ? { idExterno: c.idExterno } : {};

  const revisao = async (motivo: MotivoRevisao, pode: boolean): Promise<ResultadoAplicar> => {
    await tx.update(pagamentosExternosTable).set({ estado: "revisao", estadoFornecedor: "completed", motivoRevisao: motivo, pagoEm: agora, atualizadoEm: agora, ...ligar, ...dadosTaxa }).where(eq(pagamentosExternosTable.id, reg.id));
    if (pode) {
      await tx.update(topupRequestsTable).set({ status: "revisao_manual", processadoEm: agora, notas: `${NOME[fornecedor]}: pagamento confirmado mas NÃO creditado (${motivo}). Tratar manualmente.`, ...taxaNoPedido })
        .where(and(eq(topupRequestsTable.id, reg.topupId), inArray(topupRequestsTable.status, [...ESTADOS_CREDITAVEIS])));
    }
    await notificarAdmins(tx, `${NOME[fornecedor]}: pagamento ${c.idExterno} confirmado mas NÃO creditado (${motivo}) — carregamento #${reg.topupId}. Precisa de revisão manual.`, reg.topupId);
    return { resultado: "revisao", topupId: reg.topupId, motivo };
  };

  const creditavel = (ESTADOS_CREDITAVEIS as readonly string[]).includes(pedido.status);
  // Um id do fornecedor DIFERENTE do já gravado para este carregamento: dois pagamentos para o mesmo carregamento. Nunca se credita sozinho.
  if (reg.idExterno !== null && reg.idExterno !== c.idExterno) return revisao("id_externo_diferente", creditavel);
  // 4. Conferência contra o NOSSO registo: o valor (a linha do pagamento E a do carregamento) e a referência.
  // Um pagamento que o fornecedor NÃO diz ser real (livemode ≠ true) nunca credita sozinho.
  if (c.livemode === false) return revisao("livemode_falso", creditavel);
  if (c.moeda !== undefined && c.moeda !== "AOA") return revisao("moeda_diferente", creditavel);
  const confirmadoC = kzParaCentimos(c.valor), pedidoC = kzParaCentimos(Number(pedido.amount));
  if (confirmadoC === null || confirmadoC !== reg.valorCentimos || pedidoC === null || pedidoC !== reg.valorCentimos) return revisao("valor_diferente", creditavel);
  if (c.referencia !== pedido.reference) return revisao("referencia_diferente", creditavel);

  // 5. Crédito, tal e qual (conta inativa → revisao_manual; carregamento fora dos estados creditáveis → ja_processado).
  if (reg.idExterno === null) await tx.update(pagamentosExternosTable).set({ idExterno: c.idExterno }).where(and(eq(pagamentosExternosTable.id, reg.id), sql`${pagamentosExternosTable.idExterno} IS NULL`));
  const credito = await creditarCarregamento(tx, { topupId: reg.topupId, estadosEmCurso: [...ESTADOS_CREDITAVEIS],
    notaCreditado: `Creditado automaticamente via ${NOME[fornecedor]} (estado confirmado no fornecedor).`,
    notaContaInativa: `Pagamento confirmado na ${NOME[fornecedor]}, mas a conta está inativa: NÃO creditado. Tratar manualmente.` });
  if (credito.estado === "ja_processado") {
    // O carregamento já estava aprovado por outra via (sem novo crédito): o registo fecha-se como «completed» para o varredor não o voltar a ver.
    if (pedido.status === "aprovado") await tx.update(pagamentosExternosTable).set({ estado: "completed", estadoFornecedor: "completed", pagoEm: agora, atualizadoEm: agora, ...dadosTaxa }).where(eq(pagamentosExternosTable.id, reg.id));
    return { resultado: "ja_processado", topupId: reg.topupId };
  }
  await tx.update(topupRequestsTable).set(taxaNoPedido).where(eq(topupRequestsTable.id, reg.topupId));
  if (credito.estado === "revisao_manual") {
    await tx.update(pagamentosExternosTable).set({ estado: "revisao", estadoFornecedor: "completed", motivoRevisao: "conta_inativa", pagoEm: agora, atualizadoEm: agora, ...dadosTaxa }).where(eq(pagamentosExternosTable.id, reg.id));
    await notificarAdmins(tx, `${NOME[fornecedor]}: pagamento ${c.idExterno} confirmado mas a conta do carregamento #${reg.topupId} está inativa: NÃO creditado. Precisa de revisão manual.`, reg.topupId);
    return { resultado: "revisao", topupId: reg.topupId, motivo: "conta_inativa" };
  }
  await tx.update(pagamentosExternosTable).set({ estado: "completed", estadoFornecedor: "completed", pagoEm: agora, atualizadoEm: agora, ...dadosTaxa }).where(eq(pagamentosExternosTable.id, reg.id));
  // Auditoria (antes/depois, taxa registada) e notificação ao utilizador, na MESMA transação.
  await tx.insert(auditLogTable).values({ adminId: credito.userId, action: "pagamento_creditado", targetType: "topup", targetId: reg.topupId,
    details: { before: { saldo: credito.saldoAntes }, after: { saldo: credito.saldoDepois }, valor: credito.valor, fornecedor, idExterno: c.idExterno, evento: e.eventoId ?? null,
      fee: feeC === null ? null : feeC / 100, net: netC === null ? null : netC / 100, feePercent: pct === null ? null : Number(pct) } });
  await notificarSistema(tx, credito.userId, `O teu carregamento de ${kz(credito.valor)} foi creditado. O saldo já está na tua carteira.`);
  return { resultado: "creditado", topupId: reg.topupId, userId: credito.userId, valor: credito.valor, saldoAntes: credito.saldoAntes, saldoDepois: credito.saldoDepois };
}
