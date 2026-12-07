/**
 * Adaptador da Sellorapay ao contrato ProvedorPagamento (ENCAIXE-PR-SELLORAPAY-CLIENTE do PR 1). Traduz o formato da Sellorapay (lib/sellorapay.ts) para os estados e valores normalizados.
 * Só `consultar` (GET autoritativo) e `listarPorReferencia` alimentam `aplicarPagamento`; o corpo de um webhook nunca decide um crédito.
 */
import { SellorapayErro, criarPagamentoSellorapay, lerConfigSellorapay, listarPagamentosPorReferencia, lerPagamento, obterPagamentoSellorapay, verificarAssinaturaSellorapay, type PagamentoSellorapay } from "../sellorapay";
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
  idExterno: p.id, estado: estadoSellorapay(p.status), valor: p.amount ?? 0, referencia: p.reference, livemode: p.livemode === true,   // só credita com livemode TRUE (ausente conta como falso)
  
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
    // O id do evento vem no cabeçalho X-Sellorapay-Event-Id (lido pelo webhook); aqui só o tipo e o pagamento. Sem tipo reconhecível → null.
    const raiz = corpo !== null && typeof corpo === "object" && !Array.isArray(corpo) ? (corpo as Record<string, unknown>) : null;
    const tipo = typeof raiz?.type === "string" ? raiz.type : typeof raiz?.event === "string" ? raiz.event : "";
    if (!/^[a-z_]+(\.[a-z_]+)?$/.test(tipo)) return null;
    const p = tipo.startsWith("payment.") ? lerPagamento(corpo) : null;
    return { eventoId: "", tipo, idExterno: p?.id ?? null, estadoSugerido: ESTADO_POR_EVENTO[tipo], ignorar: !ESTADO_POR_EVENTO[tipo] };
  },
};
