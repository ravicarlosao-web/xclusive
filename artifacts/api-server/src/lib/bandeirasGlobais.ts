import { db, platformSettingsTable } from "@workspace/db";
import { inArray } from "drizzle-orm";
import { CHAVE_INTERRUPTOR as CHAVE_COLAB } from "./colab";
import { CHAVE_INTERRUPTOR as CHAVE_PRIORITARIAS } from "./mensagemPrioritaria";
import { CHAVE_RECARGAS, valorDesligaRecargas } from "./recargas";

/**
 * PR 26 — Estado GLOBAL dos interruptores que o site precisa de saber sem «sondar» rotas que respondem 403 quando estão desligadas.
 * Vai junto da resposta do utilizador (GET /auth/me, login, registo, Google): tem a mesma validade (cache) que o resto dessa resposta.
 * Regra dos interruptores: só `{"value": true}` liga; ausente ou qualquer outra coisa = desligado. EXCEÇÃO `recargasAtivas`: ligada por omissão, só `{"value": false}` a desliga.
 */
export async function bandeirasGlobais(): Promise<{ colabAtivo: boolean; mensagensPrioritariasAtivo: boolean; recargasAtivas: boolean }> {
  const linhas = await db.select({ key: platformSettingsTable.key, value: platformSettingsTable.value }).from(platformSettingsTable).where(inArray(platformSettingsTable.key, [CHAVE_COLAB, CHAVE_PRIORITARIAS, CHAVE_RECARGAS]));
  const ligado = (chave: string) => { const v = linhas.find((l) => l.key === chave)?.value; return v !== null && typeof v === "object" && !Array.isArray(v) && (v as { value?: unknown }).value === true; };
  return { colabAtivo: ligado(CHAVE_COLAB), mensagensPrioritariasAtivo: ligado(CHAVE_PRIORITARIAS),
    recargasAtivas: !valorDesligaRecargas(linhas.find((l) => l.key === CHAVE_RECARGAS)?.value) };   // as recargas são o contrário dos outros: ligadas por omissão
}
