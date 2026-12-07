/**
 * Registo dos fornecedores de pagamento (PR 1 do plano Sellorapay: abstração e dados, SEM comportamento novo visível).
 * Hoje só a kursiPay tem adaptador, e o fluxo atual da kursiPay NÃO passa por aqui (ver kursipayAdaptador.ts). A Sellorapay entra no PR 2.
 *
 * ── PONTOS DE ENCAIXE PARA O PR 2 (NÃO preencher antes; não se inventa o que o produto ainda não definiu) ──
 *  [FEITO NO PR 2] ENCAIXE-PR-SELLORAPAY-CLIENTE:  lib/pagamentos/sellorapay.ts → o cliente HTTP e o adaptador `provedorSellorapay: ProvedorPagamento` (base https://api.sellorapay.com/api/gateway/v1,
 *      chave SELLORAPAY_SECRET_KEY e segredo SELLORAPAY_WEBHOOK_SECRET só no ambiente da API; Idempotency-Key = id/referência do carregamento; telefone de 9 dígitos a começar por 9; GET /methods;
 *      sem nunca falar com a Sellorapay real nos testes: servidor simulado). Regista-se em `obterProvedor` abaixo.
 *  [FEITO NO PR 2] ENCAIXE-PR-SELLORAPAY-WEBHOOK:  routes/sellorapayWebhook.ts → POST /api/webhooks/sellorapay com express.raw (antes do express.json em app.ts), verificarWebhook → interpretarEvento →
 *      registarEventoPagamento + consultar() + aplicarPagamento na MESMA transação; webhook.test responde 200 sem creditar.
 *  [FEITO NO PR 2] ENCAIXE-PR-SELLORAPAY-VARREDOR: lib/pagamentos/varredor.ts → job periódico que consulta (GET) os pagamentos a_criar/pending/failed/expired recentes de CADA fornecedor ativo no registo e passa
 *      cada um por aplicarPagamento (a rede de segurança dos webhooks perdidos; respeita o 429 e o limite de pedidos por minuto).
 * O helper fornecedorAtivo() (lib/pagamentos/fornecedorAtivo.ts) é lido por lib/sellorapayServico.ts (visibilidade da Sellorapay); a escolha do fornecedor no admin é o PR 4.
 */
import type { FornecedorId, ProvedorPagamento } from "./tipos";
import { provedorKursipay } from "./kursipayAdaptador";
import { provedorSellorapay } from "./sellorapayAdaptador";

export * from "./tipos";
export { aplicarPagamento, ESTADOS_CREDITAVEIS, type EntradaAplicar, type ResultadoAplicar, type MotivoRevisao } from "./aplicar";
export { registarEventoPagamento, fecharEventoPagamento } from "./eventos";
export { fornecedorAtivo, interpretarFornecedorAtivo, FORNECEDOR_ATIVO_KEY, FORNECEDOR_PADRAO, SELLORAPAY_UTILIZADORES_TESTE_KEY } from "./fornecedorAtivo";
export { kzParaCentimos, centimosParaTexto } from "./valores";
export { provedorKursipay, estadoKursipay } from "./kursipayAdaptador";
export { provedorSellorapay, estadoSellorapay, MINIMO_SELLORAPAY_KZ } from "./sellorapayAdaptador";
export { confirmarEAplicar, aplicarConfirmado } from "./confirmar";
export { executarCicloVarredor, iniciarVarredorPagamentos } from "./varredor";

/** O adaptador do fornecedor; null enquanto não houver adaptador (a Sellorapay, até ao PR 2). */
export function obterProvedor(id: FornecedorId): ProvedorPagamento | null {
  if (id === "kursipay") return provedorKursipay;
  if (id === "sellorapay") return provedorSellorapay;   // PR 2: cliente em lib/sellorapay.ts, webhook em routes/sellorapayWebhook.ts, varredor em ./varredor.ts
  return null;
}
