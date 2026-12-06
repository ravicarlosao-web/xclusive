/**
 * Adaptador MÍNIMO da kursiPay ao contrato ProvedorPagamento: só EMBRULHA as funções que já existem (lib/kursipay.ts), sem mudar nenhum comportamento.
 * NADA do fluxo atual da kursiPay passa por aqui neste PR: o webhook (routes/kursipayWebhook.ts), o crédito (creditarCarregamento chamado por ele), a criação (lib/kursipayServico.ts)
 * e o ecrã continuam como estavam, com as tabelas kursipay_*. O adaptador existe para os fornecedores partilharem o mesmo contrato (e para o admin do PR 4 saber se a kursiPay está «pronta»).
 */
import { detalhesReferencia, kursipayDisponivel, criarPagamento, EnvelopeSchema, lerConfigKursipay, normalizarTelefoneAO, obterPagamento, verificarAssinatura, KursipayErro, type PagamentoKursipay } from "../kursipay";
import { VALOR_MIN } from "../carregamento";
import type { EstadoPagamento, EventoNormalizado, ProvedorPagamento, PagamentoNormalizado, ResultadoCriarPagamento } from "./tipos";
import { kzParaCentimos } from "./valores";

/** Estado da kursiPay → estado normalizado. Tudo o que não for conhecido (inclui refunded e partially_refunded) fica «pending»: nunca credita. */
export function estadoKursipay(status: string): EstadoPagamento {
  switch (status) {
    case "paid": return "completed";
    case "failed": case "canceled": case "cancelled": return "failed";
    case "expired": return "expired";
    default: return "pending";
  }
}
const ESTADO_POR_EVENTO: Record<string, EstadoPagamento> = { "payment.paid": "completed", "payment.failed": "failed", "payment.expired": "expired" };

function config() { const cfg = lerConfigKursipay(); if (!cfg) throw new KursipayErro("config", 0); return cfg; }
const cabecalho = (h: Record<string, string | string[] | undefined>, nome: string): unknown => h[nome];
const normalizar = (p: PagamentoKursipay): PagamentoNormalizado => ({ idExterno: p.id, estado: estadoKursipay(p.status), valor: p.amount.amount / 100, referencia: p.externalReference ?? null });

export const provedorKursipay: ProvedorPagamento = {
  id: "kursipay",
  configurado: () => kursipayDisponivel(),
  minimoProvedor: VALOR_MIN,
  async criar(p): Promise<ResultadoCriarPagamento> {
    const valorCentimos = kzParaCentimos(p.valorKz);
    if (valorCentimos === null || valorCentimos <= 0) throw new KursipayErro("valor_invalido", 0);
    const telefone = p.metodo === "multicaixa_express" ? normalizarTelefoneAO(p.telefone) : undefined;
    if (p.metodo === "multicaixa_express" && !telefone) throw new KursipayErro("metodo_invalido", 0);
    const r = await criarPagamento(config(), { valorCentimos, referencia: p.referencia, metodo: p.metodo, telefone: telefone ?? undefined });
    const ref = p.metodo === "reference" ? detalhesReferencia(r) : null;
    return { idExterno: r.id, estado: estadoKursipay(r.status), ...(ref ? { entidade: ref.entity, referenciaMulticaixa: ref.reference, validaAte: new Date(ref.dueAt) } : {}) };
  },
  async consultar(idExterno) { return normalizar(await obterPagamento(config(), idExterno)); },
  verificarWebhook(corpoCru, cabecalhos) {
    const cfg = lerConfigKursipay();
    return !!cfg && verificarAssinatura(corpoCru, cabecalho(cabecalhos, "kursipay-signature"), cfg.segredoWebhook);
  },
  interpretarEvento(corpo): EventoNormalizado | null {
    const r = EnvelopeSchema.safeParse(corpo); if (!r.success) return null;
    const ev = r.data, ehPagamento = ev.type.startsWith("payment.");
    return { eventoId: ev.id, tipo: ev.type, idExterno: ehPagamento ? ev.data.object.id : null, estadoSugerido: ESTADO_POR_EVENTO[ev.type], ignorar: !ESTADO_POR_EVENTO[ev.type] };
  },
};
