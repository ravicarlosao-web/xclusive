/**
 * Texto de erro ao CARREGAR uma lista ou ecrã, conforme a causa (antes todos diziam «Verifica a ligação»):
 *   429 → pedidos a mais, esperar um pouco · 5xx → problema do nosso lado · sem rede → ligação · resto → texto neutro.
 * O erro vem do cliente da API (ApiError com `status`); um `TypeError` do fetch ou `navigator.onLine === false` contam como sem ligação.
 */
export function textoErroCarregar(erro: unknown): string {
  const status = (erro as { status?: number } | null)?.status;
  if (status === 429) return 'Estás a fazer pedidos depressa demais. Espera um minuto e tenta novamente.';
  if (typeof status === 'number' && status >= 500) return 'O servidor está com dificuldades. Tenta novamente daqui a pouco.';
  const semRede = (typeof navigator !== 'undefined' && navigator.onLine === false) || (erro instanceof TypeError && typeof status !== 'number');
  if (semRede) return 'Sem ligação à internet. Verifica a ligação e tenta novamente.';
  return 'Verifica a ligação e tenta novamente.';
}
