/**
 * Telefone do registo (opcional). A pessoa escreve o número com ou sem espaços, pontos, hífens e parênteses; pode já trazer o indicativo («+351…» ou «00351…»).
 * Sai no formato internacional E.164 («+» e 8 a 15 dígitos), que é o que o servidor valida. Não é guardado: só é validado.
 */
export const SIMBOLOS_TELEFONE = /[\s().-]/g;

/** Número internacional («+…») a partir do que foi escrito e do indicativo do país escolhido; `null` se não houver número escrito. */
export function montarTelefone(prefixoPais: string, escrito: string | undefined): string | null {
  const limpo = (escrito ?? '').replace(SIMBOLOS_TELEFONE, '');
  if (limpo === '') return null;
  if (limpo.startsWith('+')) return '+' + limpo.slice(1).replace(/\D/g, '');
  if (limpo.startsWith('00')) return '+' + limpo.slice(2).replace(/\D/g, '');
  return prefixoPais + limpo.replace(/\D/g, '');
}

/** Válido = vazio (opcional) ou «+» com 8 a 15 dígitos depois de juntar o indicativo do país. */
export function telefoneValido(prefixoPais: string, escrito: string | undefined): boolean {
  const n = montarTelefone(prefixoPais, escrito);
  return n === null || /^\+\d{8,15}$/.test(n);
}
