/**
 * Varredor da kursiPay (PR 12): a rede de segurança dos webhooks perdidos e o que resolve os pedidos «em verificação» (criação ambígua). Corre no próprio processo da API (ciclo de ~60 s), sempre ativo
 * (o interruptor topup_kursipay_ativo só controla a CRIAÇÃO), só em leitura à kursiPay (GET), nunca reembolsa nada.
 *
 *  • pedidos SEM id da kursiPay («a_criar»/«em_verificacao» há mais de 2 min): procura o pagamento pela NOSSA referência (a API só consulta por id: lista-se o mais recente e compara-se o externalReference);
 *    se existir, liga o id e aplica o estado (pago → credita; pendente → fica à espera; falhado/expirado → fecha); se não existir nenhum e passarem 10 min, fecha-o localmente como expirado (sem crédito);
 *  • pedidos «pending» com id: um GET de vez em quando (a rede de segurança do webhook) e, se a kursiPay ainda o diz pendente passado o prazo do checkout (24 h + margem), fecha-o localmente (expirado);
 *  • pedidos fechados localmente (falhado, expirado, cancelado) das últimas 48 h: um GET de vez em quando para apanhar o PAGAMENTO TARDIO.
 * Todo o crédito passa por aplicarPagoKursipay (a mesma regra do webhook): idempotente, com bloqueios, e nunca credita duas vezes mesmo que o webhook corra ao mesmo tempo.
 * No máximo 30 consultas por ciclo; respeita 429/Retry-After (pára o ciclo). Nunca lança nem regista chaves, telefones ou corpos: só códigos e ids internos.
 * Os tempos só se alteram por variável de ambiente para os testes (valores fora do intervalo são ignorados).
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, kursipayPagamentosTable, topupRequestsTable } from "@workspace/db";
import { KursipayErro, lerConfigKursipay, obterPagamento, procurarPorReferencia, type ConfigKursipay, type PagamentoKursipay } from "./kursipay";
import { aplicarPagoKursipay, camposDeCobranca, ESTADO_CANCELADO, ESTADO_EM_VERIFICACAO, ESTADO_REJEITADO_ADMIN } from "./kursipayCredito";
import { lerSettingsKursipay, PRAZO_PEDIDO_H } from "./kursipayServico";
import { logger } from "./logger";
import { notificarAdmins } from "./takedown";
import { erroSeguro } from "./erroSeguro";

const tempoS = (nome: string, padrao: number, min: number, max: number): number => { const n = Number(process.env[nome]); return Number.isFinite(n) && n >= min && n <= max ? n : padrao; };
const T = () => ({
  ligarAposS: tempoS("KURSIPAY_T_LIGAR_S", 120, 1, 3600),                 // sem id: tempo de graça da criação em curso
  expirarSemPagamentoS: tempoS("KURSIPAY_T_EXPIRAR_S", 600, 2, 86_400),    // sem id e sem nada na kursiPay: fecha-se localmente
  pendenteS: tempoS("KURSIPAY_T_PENDENTE_S", 300, 1, 86_400),              // «pending» com id: um GET de 5 em 5 min (os webhooks são o caminho normal)
  tardioS: tempoS("KURSIPAY_T_TARDIO_S", 600, 1, 86_400),                  // fechados localmente: um GET de 10 em 10 min durante 48 h
  prazoPendenteS: tempoS("KURSIPAY_PRAZO_PENDENTE_S", PRAZO_PEDIDO_H * 3600, 5, 7 * 86_400),   // o checkout/referência expira às 24 h; mais a margem
});
export const MAX_CONSULTAS_POR_CICLO = 30;
const JANELA_TARDIO_H = 48;

const ultimaConsulta = new Map<number, number>();   // id da linha → quando foi consultada (memória: só limita a cadência)
let pausaAteMs = 0, emCurso = false;
export function reporVarredorKursipay(): void { ultimaConsulta.clear(); pausaAteMs = 0; emCurso = false; }

export interface ResumoCicloKursipay { consultas: number; creditados: number; ligados: number; expirados: number; limite429: boolean; erros: number }
type Linha = { id: number; topupId: number; kursipayId: string | null; estado: string; criadoEm: Date; referencia: string; topupStatus: string };

/** Fecha localmente (sem crédito) um pedido em curso. «rejeitado» continua creditável: se a kursiPay o confirmar mais tarde, o pagamento tardio credita-o. */
async function fecharLocalmente(l: Linha, estado: "expired" | "failed", nota: string, kursipayId?: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.select({ id: topupRequestsTable.id }).from(topupRequestsTable).where(eq(topupRequestsTable.id, l.topupId)).for("update");
    const r = await tx.update(kursipayPagamentosTable).set({ estado, ...(kursipayId ? { kursipayId } : {}), atualizadoEm: new Date() })
      .where(and(eq(kursipayPagamentosTable.id, l.id), sql`${kursipayPagamentosTable.estado} NOT IN ('paid', ${ESTADO_CANCELADO}, ${ESTADO_REJEITADO_ADMIN}, 'revisao')`)).returning({ id: kursipayPagamentosTable.id });
    if (!r.length) return false;
    await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoEm: new Date(), notas: nota }).where(and(eq(topupRequestsTable.id, l.topupId), inArray(topupRequestsTable.status, ["processando", "pendente"])));
    return true;
  });
}

/** Aplica o estado que a kursiPay devolveu (GET) a um pedido nosso. */
async function aplicar(cfg: ConfigKursipay, settings: Awaited<ReturnType<typeof lerSettingsKursipay>>, l: Linha, conf: PagamentoKursipay, resumo: ResumoCicloKursipay): Promise<void> {
  if (conf.status === "paid") {
    const r = await db.transaction((tx) => aplicarPagoKursipay(tx, cfg, settings, conf, { origem: "varredor" }));
    if (r.r === "creditado") resumo.creditados++;
    return;
  }
  const ligar = l.kursipayId === null;
  if (ligar) {
    // O id só se liga se o pagamento for MESMO o nosso (referência, valor e moeda coincidem): senão nem se mexe.
    const [pedido] = await db.select({ valorCentimos: kursipayPagamentosTable.valorCentimos, moeda: kursipayPagamentosTable.moeda, modo: kursipayPagamentosTable.modo, metodo: kursipayPagamentosTable.metodo }).from(kursipayPagamentosTable).where(eq(kursipayPagamentosTable.id, l.id)).limit(1);
    if (!pedido || conf.externalReference !== l.referencia || conf.amount.amount !== pedido.valorCentimos || conf.amount.currency !== pedido.moeda || conf.environment !== cfg.ambiente) {
      // Há um pagamento com a NOSSA referência mas com dados diferentes: nunca se liga nem se credita sozinho. Passado o tempo de espera fecha-se o pedido sem crédito e avisam-se os administradores.
      if ((l.estado === "a_criar" || l.estado === ESTADO_EM_VERIFICACAO) && (Date.now() - l.criadoEm.getTime()) / 1000 >= T().expirarSemPagamentoS && await fecharLocalmente(l, "expired", "kursiPay: existe um pagamento com a nossa referência mas com dados diferentes (não ligado; expirado localmente).")) {
        resumo.expirados++;
        await db.transaction((tx) => notificarAdmins(tx, `kursiPay: o pagamento ${conf.id} tem a referência do carregamento #${l.topupId} mas dados diferentes (valor, moeda ou ambiente). Não foi ligado nem creditado; confirma no painel da kursiPay.`, l.topupId)).catch(() => { /* sem alerta, o fecho mantém-se */ });
      }
      return;
    }
    const r = await db.update(kursipayPagamentosTable).set({ kursipayId: conf.id, ...(l.estado === ESTADO_EM_VERIFICACAO || l.estado === "a_criar" ? { estado: "pending" } : {}), ...camposDeCobranca(conf, pedido.modo, pedido.metodo), atualizadoEm: new Date() })
      .where(and(eq(kursipayPagamentosTable.id, l.id), sql`${kursipayPagamentosTable.kursipayId} IS NULL`)).returning({ id: kursipayPagamentosTable.id });
    if (r.length) resumo.ligados++;
  }
  if (conf.status === "failed" || conf.status === "canceled" || conf.status === "cancelled") { if (await fecharLocalmente(l, "failed", "kursiPay: pagamento recusado ou cancelado.", ligar ? conf.id : undefined)) resumo.expirados++; return; }
  if (conf.status === "expired") { if (await fecharLocalmente(l, "expired", "kursiPay: pagamento expirado.", ligar ? conf.id : undefined)) resumo.expirados++; return; }
  // Ainda pendente na kursiPay: se já passou o prazo do checkout, fecha-se localmente (continua creditável se for pago mais tarde).
  const idade = (Date.now() - l.criadoEm.getTime()) / 1000;
  if (l.estado === "pending" && idade >= T().prazoPendenteS) { if (await fecharLocalmente(l, "expired", "kursiPay: pedido expirado localmente (o prazo do pagamento terminou).")) resumo.expirados++; }
}

export async function executarCicloKursipay(): Promise<ResumoCicloKursipay> {
  const resumo: ResumoCicloKursipay = { consultas: 0, creditados: 0, ligados: 0, expirados: 0, limite429: false, erros: 0 };
  if (emCurso || Date.now() < pausaAteMs) return resumo;
  const cfg = lerConfigKursipay();
  if (!cfg) return resumo;
  emCurso = true;
  try {
    const t = T(), settings = await lerSettingsKursipay(), agora = Date.now();
    const linhas: Linha[] = await db.select({ id: kursipayPagamentosTable.id, topupId: kursipayPagamentosTable.topupRequestId, kursipayId: kursipayPagamentosTable.kursipayId, estado: kursipayPagamentosTable.estado, criadoEm: kursipayPagamentosTable.criadoEm, referencia: topupRequestsTable.reference, topupStatus: topupRequestsTable.status })
      .from(kursipayPagamentosTable).innerJoin(topupRequestsTable, eq(topupRequestsTable.id, kursipayPagamentosTable.topupRequestId))
      .where(and(sql`${topupRequestsTable.status} IN ('processando', 'pendente', 'rejeitado')`, sql`(${kursipayPagamentosTable.estado} IN ('a_criar', ${ESTADO_EM_VERIFICACAO}, 'pending') OR (${kursipayPagamentosTable.estado} IN ('failed', 'expired', ${ESTADO_CANCELADO}) AND ${kursipayPagamentosTable.criadoEm} > now() - (${JANELA_TARDIO_H} * interval '1 hour')))`))
      .orderBy(asc(kursipayPagamentosTable.atualizadoEm)).limit(300);
    const vez = (l: Linha): boolean => {
      const idade = (agora - l.criadoEm.getTime()) / 1000, u = ultimaConsulta.get(l.id) ?? 0;
      const espera = l.kursipayId === null && (l.estado === "a_criar" || l.estado === ESTADO_EM_VERIFICACAO) ? Math.min(30, t.ligarAposS) : l.estado === "pending" ? t.pendenteS : t.tardioS;
      if (l.kursipayId === null && (l.estado === "a_criar" || l.estado === ESTADO_EM_VERIFICACAO) && idade < t.ligarAposS) return false;
      if (l.estado === "pending" && idade < t.pendenteS) return false;   // um pedido recém-criado é do webhook
      if ((l.estado === "failed" || l.estado === "expired" || l.estado === ESTADO_CANCELADO) && idade < t.tardioS) return false;   // um fecho recente ainda é do webhook; o pagamento tardio procura-se mais tarde
      return agora - u >= espera * 1000;
    };
    for (const l of linhas.filter(vez).slice(0, MAX_CONSULTAS_POR_CICLO)) {
      try {
        ultimaConsulta.set(l.id, Date.now()); resumo.consultas++;
        let conf: PagamentoKursipay | null;
        if (l.kursipayId) conf = await obterPagamento(cfg, l.kursipayId);
        else {
          conf = await procurarPorReferencia(cfg, l.referencia, l.criadoEm);
          if (!conf) {
            if ((l.estado === "a_criar" || l.estado === ESTADO_EM_VERIFICACAO) && (Date.now() - l.criadoEm.getTime()) / 1000 >= t.expirarSemPagamentoS && await fecharLocalmente(l, "expired", "kursiPay: a kursiPay não tem nenhum pagamento para este pedido (expirado localmente).")) resumo.expirados++;
            continue;
          }
        }
        await aplicar(cfg, settings, l, conf, resumo);
      } catch (e) {
        if (e instanceof KursipayErro && e.codigo === "rate_limited") { pausaAteMs = Date.now() + (e.retryAfterS ?? 30) * 1000; resumo.limite429 = true; break; }   // 429: pára e espera o Retry-After
        resumo.erros++;
        logger.warn({ codigo: "kursipay_varredor_falhou", linha: l.id, ...(e instanceof KursipayErro ? { motivo: e.codigo, http: e.http } : { erro: erroSeguro(e) }) }, "Varredor da kursiPay: consulta falhada (tenta no ciclo seguinte)");
      }
    }
  } catch (e) { resumo.erros++; logger.error({ codigo: "kursipay_varredor_ciclo", erro: erroSeguro(e) }, "Varredor da kursiPay: ciclo falhado"); }
  finally { emCurso = false; }
  return resumo;
}

/** Arranca o job no próprio processo da API (sem processo novo). Chamado uma vez em index.ts. Sem kursiPay configurada não faz nada. */
export function iniciarVarredorKursipay(): void {
  const n = Number(process.env.KURSIPAY_VARREDOR_MS), ms = Number.isFinite(n) && n >= 500 && n <= 3_600_000 ? n : 60_000;
  const tick = () => { executarCicloKursipay().then((r) => { if (r.creditados > 0 || r.ligados > 0 || r.expirados > 0) logger.info({ codigo: "kursipay_varredor", ...r }, "Varredor da kursiPay"); }).catch(() => { /* já registado dentro */ }); };
  setTimeout(tick, process.env.KURSIPAY_VARREDOR_MS ? ms : Math.min(ms, 15_000)).unref();   // com o intervalo por defeito o 1.º ciclo é aos 15 s (apanha o que ficou por fazer num reinício)
  setInterval(tick, ms).unref();
}
