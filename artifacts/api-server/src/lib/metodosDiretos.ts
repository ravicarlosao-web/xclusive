/**
 * Que métodos de carregamento DIRETOS (Multicaixa Express e Pagamento por Referência) estão utilizáveis por ESTA conta, agora.
 * Lido do estado real do servidor (definições na BD, lista de teste, chaves do ambiente, métodos do fornecedor), nunca de valores fixos no front.
 * O ecrã «Carregar Carteira» usa-o para decidir se esconde a transferência manual: com pelo menos um método direto utilizável a transferência fica de fora;
 * sem nenhum, é a alternativa. Só LÊ: não cria pagamentos, não toca em créditos, webhooks nem varredores.
 *   fornecedor: quem serve os métodos diretos (a Sellorapay, quando é o fornecedor ativo desta conta, tem prioridade, como no ecrã; depois a cobrança direta da kursiPay; depois a AppyPay antiga).
 */
import { lerConfigKursipay } from "./kursipay";
import { elegivelDireto, lerSettingsKursipay } from "./kursipayServico";
import { lerConfigSellorapay } from "./sellorapay";
import { elegivelSellorapay, lerSettingsSellorapay, metodosDisponiveis } from "./sellorapayServico";
import { lerConfigTopup } from "./topupConfig";

export type FornecedorDireto = "sellorapay" | "kursipay" | "appypay";
export interface MetodosDiretos { disponivel: boolean; fornecedor: FornecedorDireto | null; express: boolean; referencia: boolean }

export async function lerMetodosDiretos(userId: number): Promise<MetodosDiretos> {
  const nenhum: MetodosDiretos = { disponivel: false, fornecedor: null, express: false, referencia: false };
  // Sellorapay é o fornecedor ativo para esta conta: só valem os métodos que ela serve («false» = indisponível; «null» = não se sabe, o ecrã trata como disponível).
  const cfgSp = lerConfigSellorapay();
  if (elegivelSellorapay(await lerSettingsSellorapay(), cfgSp, userId) && cfgSp) {
    const m = await metodosDisponiveis(cfgSp);
    const express = m?.express !== false, referencia = m?.referencia !== false;
    return { disponivel: express || referencia, fornecedor: "sellorapay", express, referencia };
  }
  // kursiPay: cobrança direta ligada (chave kursipay_direto_ativo) e utilizável por esta conta. O checkout hospedado («Pagar online») NÃO conta como método direto.
  const cfgKp = lerConfigKursipay();
  if (cfgKp && elegivelDireto(await lerSettingsKursipay(), cfgKp, userId)) return { disponivel: true, fornecedor: "kursipay", express: true, referencia: true };
  // AppyPay (chave topup_metodos_automaticos_ativos).
  if ((await lerConfigTopup()).automaticos) return { disponivel: true, fornecedor: "appypay", express: true, referencia: true };
  return nenhum;
}
