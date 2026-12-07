/**
 * Fornecedor ATIVO para os carregamentos novos: platform_settings.pagamentos_fornecedor_ativo, value = {"value": "kursipay" | "sellorapay"}.
 * Chave ausente ou valor inválido (qualquer outra coisa) = 'kursipay': o comportamento atual fica preservado até alguém escolher outro de propósito.
 * PR 1: ainda NÃO é lido por nenhum fluxo (a criação de carregamentos continua a usar os caminhos de hoje). O PR 2 liga-o à criação dos pagamentos; o PR 4 põe o botão de troca no admin.
 */
import { eq } from "drizzle-orm";
import { db, platformSettingsTable } from "@workspace/db";
import { ehFornecedor, type FornecedorId } from "./tipos";

export const FORNECEDOR_ATIVO_KEY = "pagamentos_fornecedor_ativo";
export const FORNECEDOR_PADRAO: FornecedorId = "kursipay";
/**
 * NOME RESERVADO (PR 3, não usado aqui): lista de ids de utilizador que veem e usam a Sellorapay até ao lançamento, ao estilo de kursipay_sandbox_utilizadores
 * (platform_settings, value = {"value": [ids]}).
 */
export const SELLORAPAY_UTILIZADORES_TESTE_KEY = "sellorapay_utilizadores_teste";

/** O valor guardado ({"value": "sellorapay"}) → fornecedor; qualquer coisa inválida → o padrão. */
export function interpretarFornecedorAtivo(valor: unknown): FornecedorId {
  const v = valor !== null && typeof valor === "object" && !Array.isArray(valor) ? (valor as { value?: unknown }).value : undefined;
  return ehFornecedor(v) ? v : FORNECEDOR_PADRAO;
}

export async function fornecedorAtivo(q: Pick<typeof db, "select"> = db): Promise<FornecedorId> {
  const [r] = await q.select({ value: platformSettingsTable.value }).from(platformSettingsTable).where(eq(platformSettingsTable.key, FORNECEDOR_ATIVO_KEY)).limit(1);
  return interpretarFornecedorAtivo(r?.value);
}
