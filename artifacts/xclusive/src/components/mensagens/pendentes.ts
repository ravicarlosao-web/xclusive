import { lerLocal, escreverLocal, removerLocal } from '@/lib/armazenamento';

/**
 * Mensagens de texto ainda não confirmadas pelo servidor («a enviar» ou «não enviada»), por conta e conversa.
 * Ficam em memória (sobrevivem a sair da conversa) e em `armazenamento.ts` (sobrevivem a recarregar a página); só texto, nunca ficheiros. 7 dias; no máximo 30 por conversa.
 */
export interface Pendente {
  /** Identificador único da mensagem, gerado no cliente: vai no cabeçalho Idempotency-Key e impede duplicados num reenvio. */
  clientId: string;
  texto: string;
  estado: 'a_enviar' | 'falhou';
  /** Causa da falha, em português. */
  erro?: string;
  /** A falha foi de ligação/servidor (volta a tentar sozinha quando a ligação volta); as outras são recusas do servidor. */
  rede?: boolean;
  criadoEm: number;
  /** Último id de mensagem conhecido ANTES do envio: o reenvio procura aqui se o servidor afinal a gravou. */
  ultimoIdAntes: number | null;
}

const CHAVE = 'xclusive_msgs_pendentes';
const VALIDADE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_POR_CONVERSA = 30;
const memoria = new Map<string, Pendente[]>();
const chave = (uid: number, convId: number) => `${uid}:${convId}`;

type Guardado = Record<string, Pendente[]>;
function lerTudo(): Guardado {
  try { const b = lerLocal(CHAVE); const j = b ? JSON.parse(b) : null; return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}

export function lerPendentes(uid: number | undefined, convId: number, agora = Date.now()): Pendente[] {
  if (!uid) return [];
  const k = chave(uid, convId);
  const m = memoria.get(k);
  if (m) return m;
  const l = (lerTudo()[k] ?? [])
    .filter((p) => p && typeof p.clientId === 'string' && typeof p.texto === 'string' && agora - p.criadoEm <= VALIDADE_MS)
    .map((p): Pendente => ({ ...p, estado: 'falhou', rede: true, erro: p.erro ?? 'Não foi possível confirmar o envio.' }));   // depois de recarregar não se sabe se chegou: fica «não enviada» (o reenvio confirma primeiro)
  memoria.set(k, l);
  return l;
}

export function gravarPendentes(uid: number | undefined, convId: number, lista: Pendente[]): void {
  if (!uid) return;
  const k = chave(uid, convId);
  const l = lista.slice(-MAX_POR_CONVERSA);
  memoria.set(k, l);
  try {
    const t = lerTudo();
    if (l.length) t[k] = l; else delete t[k];
    if (Object.keys(t).length) escreverLocal(CHAVE, JSON.stringify(t)); else removerLocal(CHAVE);
  } catch { /* sem armazenamento: fica só em memória */ }
}

/** Terminar sessão: as mensagens por enviar não ficam no aparelho. */
export function apagarTodosPendentes(): void {
  memoria.clear();
  try { removerLocal(CHAVE); } catch { /* nada */ }
}
