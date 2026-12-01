/** Destaques: limites (iguais aos da API, que é quem decide) e texto de erro legível em pt-AO. */
export const DESTAQUES_LIMITES = { maxDestaques: 8, maxItens: 30, tituloMax: 24 } as const;

export function textoErroDestaques(e: unknown, acao: 'carregar' | 'guardar' | 'apagar'): string {
  const status = (e as { status?: number } | null)?.status;
  const data = (e as { data?: { error?: unknown } } | null)?.data;
  if (status && status >= 400 && status < 500 && data && typeof data.error === 'string' && data.error) return data.error;
  if (status === 429) return 'Demasiados pedidos seguidos. Espera um pouco e tenta de novo.';
  const verbo = { carregar: 'carregar os destaques', guardar: 'guardar o destaque', apagar: 'apagar o destaque' }[acao];
  return `Não foi possível ${verbo}. Tenta novamente.`;
}

/** Contagem de caracteres como a API (cada emoji conta 1). */
export function contarTitulo(t: string): number { return Array.from(t.trim()).length; }
