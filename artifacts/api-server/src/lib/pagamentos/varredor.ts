/**
 * Varredor de pagamentos externos (ENCAIXE-PR-SELLORAPAY-VARREDOR do PR 1): a rede de segurança dos webhooks perdidos e o que resolve os carregamentos «em verificação».
 * Corre no próprio processo da API, sempre ativo (ciclo de ~60 s) para TODOS os fornecedores com adaptador e configurados (hoje só a Sellorapay; a kursiPay atual tem o seu fluxo e não tem linhas aqui).
 *
 *  • consulta GET /payments/{id} dos pagamentos a_criar/pending e dos failed/expired das últimas 48 h (para apanhar o pagamento TARDIO) e passa cada resposta pela MESMA aplicarPagamento do webhook;
 *  • no máximo 60 consultas por ciclo; nunca o mesmo pagamento mais de uma vez a cada 10 s; os failed/expired só de 5 em 5 min; respeita 429/Retry-After (pára o ciclo e espera);
 *  • a_criar sem id há mais de 2 min: GET /payments?reference= liga o id do fornecedor (então GET + aplicarPagamento); se não existir nada e passarem 10 min, fecha-o localmente como expirado, com motivo
 *    (continua creditável se o pagamento aparecer mais tarde: a referência liga-o).
 * Nunca lança nem regista chaves, telefones ou corpos: só códigos e ids internos. Os tempos só se alteram por variável de ambiente para os testes (valores fora do intervalo são ignorados).
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, pagamentosExternosTable, topupRequestsTable } from "@workspace/db";
import { SellorapayErro } from "../sellorapay";
import { logger } from "../logger";
import { erroSeguro } from "../erroSeguro";
import { notificarAdmins } from "../takedown";
import { confirmarEAplicar } from "./confirmar";
import { FORNECEDORES, type FornecedorId, type ProvedorPagamento } from "./tipos";
import { provedorKursipay } from "./kursipayAdaptador";
import { provedorSellorapay } from "./sellorapayAdaptador";

const tempoS = (nome: string, padrao: number, min: number, max: number): number => { const n = Number(process.env[nome]); return Number.isFinite(n) && n >= min && n <= max ? n : padrao; };
const T = () => ({ ligarAposS: tempoS("PAGAMENTOS_T_LIGAR_S", 120, 1, 3600), expirarAposS: tempoS("PAGAMENTOS_T_EXPIRAR_S", 600, 2, 86_400), repetirS: tempoS("PAGAMENTOS_T_REPETIR_S", 10, 0, 3600), tardioS: tempoS("PAGAMENTOS_T_TARDIO_S", 300, 0, 86_400) });
export const MAX_CONSULTAS_POR_CICLO = 60;
const JANELA_TARDIO_H = 48;

/** Fornecedores com adaptador (a Sellorapay; a kursiPay só existe como contrato: o seu fluxo atual não passa por aqui). */
const provedores = (): ProvedorPagamento[] => (FORNECEDORES as readonly FornecedorId[]).map((id) => (id === "sellorapay" ? provedorSellorapay : id === "kursipay" ? provedorKursipay : null)).filter((p): p is ProvedorPagamento => p !== null);

const ultimaConsulta = new Map<number, number>();   // id da linha → quando foi consultada (memória: só limita a cadência; reiniciar apenas permite uma consulta a mais)
let pausaAteMs = 0, emCurso = false;
export function reporVarredor(): void { ultimaConsulta.clear(); pausaAteMs = 0; emCurso = false; }

export interface ResumoCiclo { consultas: number; creditados: number; ligados: number; expirados: number; limite429: boolean; erros: number }

async function expirarLocalmente(provedorId: FornecedorId, linhaId: number, topupId: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.select({ id: topupRequestsTable.id }).from(topupRequestsTable).where(eq(topupRequestsTable.id, topupId)).for("update");
    const r = await tx.update(pagamentosExternosTable).set({ estado: "expired", motivoRevisao: "sem_pagamento_no_fornecedor", atualizadoEm: new Date() })
      .where(and(eq(pagamentosExternosTable.id, linhaId), eq(pagamentosExternosTable.estado, "a_criar"))).returning({ id: pagamentosExternosTable.id });
    if (r.length) await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoEm: new Date(), notas: `${provedorId}: o fornecedor não tem nenhum pagamento para este pedido (expirado localmente).` }).where(and(eq(topupRequestsTable.id, topupId), eq(topupRequestsTable.status, "processando")));
  });
}

export async function executarCicloVarredor(): Promise<ResumoCiclo> {
  const resumo: ResumoCiclo = { consultas: 0, creditados: 0, ligados: 0, expirados: 0, limite429: false, erros: 0 };
  if (emCurso || Date.now() < pausaAteMs) return resumo;
  emCurso = true;
  try {
    const t = T();
    for (const provedor of provedores()) {
      if (!provedor.configurado() || resumo.limite429) continue;
      const agora = Date.now();
      const linhas = await db.select({ id: pagamentosExternosTable.id, topupId: pagamentosExternosTable.topupRequestId, idExterno: pagamentosExternosTable.idExterno, estado: pagamentosExternosTable.estado, criadoEm: pagamentosExternosTable.criadoEm, referencia: topupRequestsTable.reference })
        .from(pagamentosExternosTable).innerJoin(topupRequestsTable, eq(topupRequestsTable.id, pagamentosExternosTable.topupRequestId))
        .where(and(eq(pagamentosExternosTable.fornecedor, provedor.id), sql`(${pagamentosExternosTable.estado} IN ('a_criar', 'pending') OR (${pagamentosExternosTable.estado} IN ('failed', 'expired') AND ${pagamentosExternosTable.criadoEm} > now() - (${JANELA_TARDIO_H} * interval '1 hour')))`))
        .orderBy(asc(pagamentosExternosTable.atualizadoEm)).limit(500);
      const vez = (l: { id: number; estado: string }) => { const u = ultimaConsulta.get(l.id) ?? 0, min = (l.estado === "failed" || l.estado === "expired" ? t.tardioS : t.repetirS) * 1000; return agora - u >= min; };
      const ordem = linhas.filter(vez).sort((a, b) => ((a.estado === "a_criar" || a.estado === "pending" ? 0 : 1) - (b.estado === "a_criar" || b.estado === "pending" ? 0 : 1)) || ((ultimaConsulta.get(a.id) ?? 0) - (ultimaConsulta.get(b.id) ?? 0))).slice(0, MAX_CONSULTAS_POR_CICLO);
      for (const l of ordem) {
        try {
          ultimaConsulta.set(l.id, Date.now());
          let idExterno = l.idExterno;
          if (!idExterno) {
            // Sem id do fornecedor: procura pela NOSSA referência (só depois do tempo de graça da criação em curso).
            if (!provedor.listarPorReferencia || (Date.now() - l.criadoEm.getTime()) / 1000 < t.ligarAposS) continue;
            resumo.consultas++;
            const lista = await provedor.listarPorReferencia(l.referencia);
            if (lista.length > 1) { await db.transaction((tx) => notificarAdmins(tx, `${provedor.id}: há ${lista.length} pagamentos com a referência do carregamento #${l.topupId}. Precisa de revisão manual.`, l.topupId)); continue; }
            if (lista.length === 0) {
              if (l.estado === "a_criar" && (Date.now() - l.criadoEm.getTime()) / 1000 >= t.expirarAposS) { await expirarLocalmente(provedor.id, l.id, l.topupId); resumo.expirados++; }
              continue;
            }
            idExterno = lista[0]!.idExterno; resumo.ligados++;
          } else resumo.consultas++;
          const { resultado } = await confirmarEAplicar(provedor, idExterno);
          if (resultado.resultado === "creditado") resumo.creditados++;
        } catch (e) {
          if (e instanceof SellorapayErro && e.limite) { pausaAteMs = Date.now() + (e.retryAfterS ?? 30) * 1000; resumo.limite429 = true; break; }   // 429: pára e espera o Retry-After
          resumo.erros++;
          logger.warn({ codigo: "pagamentos_varredor_falhou", fornecedor: provedor.id, linha: l.id, ...(e instanceof SellorapayErro ? { tipo: e.tipo, http: e.http } : { erro: erroSeguro(e) }) }, "Varredor de pagamentos: consulta falhada (tenta no ciclo seguinte)");
        }
      }
    }
  } catch (e) { resumo.erros++; logger.error({ codigo: "pagamentos_varredor_ciclo", erro: erroSeguro(e) }, "Varredor de pagamentos: ciclo falhado"); }
  finally { emCurso = false; }
  return resumo;
}

/** Arranca o job no próprio processo da API (sem processo novo). Chamado uma vez em index.ts. */
export function iniciarVarredorPagamentos(): void {
  const n = Number(process.env.PAGAMENTOS_VARREDOR_MS), ms = Number.isFinite(n) && n >= 500 && n <= 3_600_000 ? n : 60_000;
  const tick = () => { executarCicloVarredor().then((r) => { if (r.creditados > 0 || r.ligados > 0 || r.expirados > 0) logger.info({ codigo: "pagamentos_varredor", ...r }, "Varredor de pagamentos"); }).catch(() => { /* já registado dentro */ }); };
  setTimeout(tick, process.env.PAGAMENTOS_VARREDOR_MS ? ms : Math.min(ms, 5000)).unref();   // com o intervalo por defeito o 1.º ciclo é aos 5 s (apanha o que ficou por fazer num reinício)
  setInterval(tick, ms).unref();
}
