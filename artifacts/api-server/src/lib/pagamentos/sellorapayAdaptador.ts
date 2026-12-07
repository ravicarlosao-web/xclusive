/**
 * Adaptador da Sellorapay ao contrato ProvedorPagamento (ENCAIXE-PR-SELLORAPAY-CLIENTE do PR 1). Traduz o formato da Sellorapay (lib/sellorapay.ts) para os estados e valores normalizados.
 * Só `consultar` (GET autoritativo) e `listarPorReferencia` alimentam `aplicarPagamento`; o corpo de um webhook nunca decide um crédito.
 */
import { SellorapayErro, criarPagamentoSellorapay, lerConfigSellorapay, lerEnvelope, listarPagamentosPorReferencia, obterPagamentoSellorapay, verificarAssinaturaSellorapay, type PagamentoSellorapay } from "../sellorapay";
import type { EstadoPagamento, EventoNormalizado, PagamentoNormalizado, ProvedorPagamento, ResultadoCriarPagamento } from "./tipos";

export const MINIMO_SELLORAPAY_KZ = 2000;

/** Estado da Sellorapay → normalizado. Qualquer estado desconhecido fica «pending» (nunca credita). */
export function estadoSellorapay(status: string): EstadoPagamento {
  switch (status) {
    case "completed": return "completed";
    case "failed": return "failed";
    case "expired": return "expired";
    default: return "pending";
  }
}
const ESTADO_POR_EVENTO: Record<string, EstadoPagamento> = { "payment.pending": "pending", "payment.completed": "completed", "payment.failed": "failed", "payment.expired": "expired" };

function config() { const cfg = lerConfigSellorapay(); if (!cfg) throw new SellorapayErro("http", 0, "config"); return cfg; }
export const normalizarSellorapay = (p: PagamentoSellorapay): PagamentoNormalizado => ({
  // Valores em Kz INTEIROS (contrato); a conversão para cêntimos faz-se em valores.ts (kzParaCentimos), em aplicarPagamento.
  idExterno: p.id, estado: estadoSellorapay(p.status), valor: p.amount ?? 0, referencia: p.reference, livemode: p.livemode === true, moeda: p.currency ?? "",   // só credita com livemode TRUE (ausente conta como falso)
  
  ...(p.fee !== undefined ? { fee: p.fee } : {}), ...(p.net !== undefined ? { net: p.net } : {}), ...(p.feePercent !== undefined ? { feePercent: p.feePercent } : {}),
  ...(p.entidade ? { entidade: p.entidade } : {}), ...(p.referenciaMulticaixa ? { referenciaMulticaixa: p.referenciaMulticaixa } : {}), ...(p.validaAte ? { validaAte: p.validaAte } : {}),
});

export const provedorSellorapay: ProvedorPagamento = {
  id: "sellorapay",
  configurado: () => lerConfigSellorapay() !== null,
  minimoProvedor: MINIMO_SELLORAPAY_KZ,
  async criar(p): Promise<ResultadoCriarPagamento> {
    const telefone9 = p.metodo === "multicaixa_express" ? (p.telefone ?? "").replace(/\D/g, "").slice(-9) : undefined;
    const { pagamento } = await criarPagamentoSellorapay(config(), { valorKz: p.valorKz, referencia: p.referencia, metodo: p.metodo, telefone9, idempotencyKey: `xclusive-${p.referencia}` });
    return { idExterno: pagamento.id, estado: estadoSellorapay(pagamento.status), ...(pagamento.entidade ? { entidade: pagamento.entidade } : {}), ...(pagamento.referenciaMulticaixa ? { referenciaMulticaixa: pagamento.referenciaMulticaixa } : {}), ...(pagamento.validaAte ? { validaAte: pagamento.validaAte } : {}) };
  },
  async consultar(idExterno) { return normalizarSellorapay(await obterPagamentoSellorapay(config(), idExterno)); },
  async listarPorReferencia(referencia) { return (await listarPagamentosPorReferencia(config(), referencia)).map(normalizarSellorapay); },
  verificarWebhook(corpoCru, cabecalhos) {
    const cfg = lerConfigSellorapay();
    return !!cfg && verificarAssinaturaSellorapay(corpoCru, cabecalhos["x-sellorapay-signature"], cfg.segredoWebhook);
  },
  interpretarEvento(corpo): EventoNormalizado | null {
    // Envelope { id: "evt_…", type, created_at, livemode, data: payment }. O id do evento é o do corpo (igual ao cabeçalho X-Sellorapay-Event-Id). Sem envelope legível → null.
    const e = lerEnvelope(corpo); if (!e) return null;
    return { eventoId: e.id, tipo: e.tipo, idExterno: e.pagamento?.id ?? null, estadoSugerido: ESTADO_POR_EVENTO[e.tipo], ignorar: !ESTADO_POR_EVENTO[e.tipo] };
  },
};
