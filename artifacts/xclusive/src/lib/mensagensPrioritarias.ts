import { useGetPriorityMessageOffer, getGetPriorityMessageOfferQueryKey } from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';
import { LIMITES_GORJETA, kzLimite } from '@/lib/limitesGorjeta';

/**
 * PR 22 — Mensagens prioritárias (parte ecrã). Tudo o que é novo só aparece com o interruptor global LIGADO (servidor: platform_settings.mensagens_prioritarias_ativo);
 * desligado, o servidor responde 403 «funcionalidade_desligada» às rotas novas e nenhum ecrã, botão ou texto muda para ninguém.
 * Os limites do preço são os das gorjetas em conversas (o servidor é a autoridade): lib/limitesGorjeta.ts.
 */
export const PRIORITARIA = {
  textoMax: 500,
  precoMin: LIMITES_GORJETA.mensagem.min,
  precoMax: LIMITES_GORJETA.mensagem.max,
} as const;

export const kzPrior = kzLimite;
export const novaChavePrioritaria = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);

/** Etiqueta visível das mensagens prioritárias. */
export const etiquetaPrioritaria = (valor: number): string => `Prioritária · ${kzPrior(valor)} Kz`;

const codigoDe = (e: unknown): string | undefined => (e as { data?: { codigo?: string } } | null)?.data?.codigo;
const statusDe = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;

/** A rota respondeu «funcionalidade desligada» (403)? */
export const estaDesligada = (e: unknown): boolean => statusDe(e) === 403 && codigoDe(e) === 'funcionalidade_desligada';

/**
 * O interruptor global está ligado? Pergunta-se ao servidor com a PRÓPRIA conta (a oferta pública de quem não é criadora responde 200 «não disponível»,
 * e com o interruptor desligado responde 403): não há endpoint novo. Sem sessão ou com qualquer erro, conta como desligado.
 */
export function useFuncionalidadePrioritarias(): boolean {
  const { user } = useAuth();
  const username = user?.username ?? '';
  const q = useGetPriorityMessageOffer(username, {
    query: { queryKey: getGetPriorityMessageOfferQueryKey(username), enabled: !!username, retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false },
  });
  return q.isSuccess;
}

/**
 * A oferta de uma criadora para ESTE utilizador. `ativa` = interruptor ligado; `oferecer` = pode e deve ver «Enviar mensagem prioritária · X Kz»:
 * a criadora tem a opção ligada e o utilizador NÃO pode escrever-lhe de graça e não tem outra prioritária pendente.
 */
export function useOfertaPrioritaria(username: string, enabled: boolean) {
  const q = useGetPriorityMessageOffer(username, {
    query: { queryKey: getGetPriorityMessageOfferQueryKey(username), enabled: enabled && !!username, retry: false, staleTime: 0, refetchOnWindowFocus: false },
  });
  const o = q.data;
  const ativa = q.isSuccess;
  const preco = typeof o?.preco === 'number' ? o.preco : null;
  return {
    ativa, oferta: o, preco, carregando: q.isLoading,
    pendente: !!o?.pendente,
    podeEscreverGratis: !!o?.podeEscreverGratis,
    oferecer: ativa && !!o?.disponivel && preco !== null && !o.podeEscreverGratis && !o.pendente,
    refazer: () => q.refetch(),
  };
}

export interface ErroPrioritaria {
  texto: string;
  /** O saldo não chega: mostra «Saldo insuficiente» e o botão para carregar. */
  semSaldo?: boolean;
  /** A chave de idempotência já não serve (outro pedido ou outro preço): gera-se uma nova. */
  novaChave?: boolean;
  /** O preço mudou: valor novo que o utilizador tem de voltar a confirmar. */
  precoNovo?: number;
  /** Já pode escrever de graça / já há uma pendente / indisponível: o estado da oferta mudou e a janela deve recarregá-lo. */
  recarregar?: boolean;
  /** Nada mais há a fazer aqui (indisponível, desligada): o botão de pagar fica desativado. */
  bloqueado?: boolean;
}

/** Texto (pt-PT, sem jargão) de cada recusa do servidor. O bloqueio nunca se revela: bloqueios e contas indisponíveis dão a mesma mensagem genérica. */
export function interpretarErroPrioritaria(e: unknown, saldo: number | null): ErroPrioritaria {
  const st = statusDe(e), cod = codigoDe(e);
  const d = (e as { data?: { error?: string; preco?: number } } | null)?.data;
  const servidor = typeof d?.error === 'string' && d.error ? d.error : null;
  if (st === 402 || cod === 'saldo_insuficiente') return { texto: 'Saldo insuficiente.', semSaldo: true, recarregar: true };
  if (st === 409 && cod === 'preco_mudou') {
    const novo = typeof d?.preco === 'number' ? d.preco : undefined;
    return { texto: novo !== undefined ? `O preço mudou para ${kzPrior(novo)} Kz. Confirma para enviar com o novo preço.` : 'O preço mudou. Confirma o novo valor para enviar.', precoNovo: novo, novaChave: true, recarregar: novo === undefined };
  }
  if (st === 409 && cod === 'prioritaria_pendente') return { texto: 'Já tens uma mensagem prioritária pendente para esta criadora. Aguarda a resposta.', recarregar: true, bloqueado: true };
  if (st === 409 && cod === 'pode_escrever_gratis') return { texto: 'Já podes escrever a esta criadora sem pagar. Nada foi cobrado.', recarregar: true, bloqueado: true };
  if (st === 409 && cod === 'chave_reutilizada') return { texto: 'Houve um conflito com o pedido anterior. Tenta novamente.', novaChave: true };
  if (st === 429 && cod === 'limite_diario') return { texto: 'Atingiste o limite diário de mensagens prioritárias. Tenta novamente mais tarde.', bloqueado: true };
  if (st === 429) return { texto: 'Demasiados pedidos seguidos. Tenta novamente dentro de 1 minuto.' };
  if (st === 403 && cod === 'funcionalidade_desligada') return { texto: 'As mensagens prioritárias não estão disponíveis neste momento.', bloqueado: true, recarregar: true };
  // Bloqueio (nos dois sentidos), conta inativa, criadora sem a opção, conta de administração, conversa indisponível: SEMPRE a mesma frase, sem revelar o motivo
  if (st === 404 || (st === 403 && ['indisponivel', 'bloqueaste', 'conta_nao_permitida', 'conta_inativa', 'so_criadoras_verificadas'].includes(cod ?? ''))) {
    return { texto: 'Não é possível enviar uma mensagem prioritária a esta conta.', bloqueado: true, recarregar: true };
  }
  if (st === 400 && (cod === 'texto_invalido' || cod === 'valor_invalido') && servidor) return { texto: servidor };
  if (st === 503) return { texto: 'Não foi possível processar o pagamento agora. Nada foi cobrado. Tenta novamente.' };
  void saldo;
  return { texto: 'Não foi possível enviar. Tenta novamente: não serás cobrado duas vezes.' };
}
