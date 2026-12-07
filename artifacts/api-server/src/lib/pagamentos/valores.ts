/** Conversões de dinheiro dos fornecedores novos: Kz ↔ cêntimos INTEIROS exatos (nunca se arredonda um valor inválido). */

/** Valor em Kz → cêntimos inteiros exatos (no máximo 2 casas decimais); null se não for representável (ex.: 500.999, NaN, Infinity, negativo). */
export function kzParaCentimos(kz: unknown): number | null {
  if (typeof kz !== "number" || !Number.isFinite(kz) || kz < 0) return null;
  const c = Math.round(kz * 100);
  return Math.abs(kz * 100 - c) < 1e-6 && Number.isSafeInteger(c) ? c : null;
}

/** Cêntimos inteiros → texto «1234.50» (para as colunas numeric(12,2)). */
export const centimosParaTexto = (c: number): string => (c / 100).toFixed(2);
