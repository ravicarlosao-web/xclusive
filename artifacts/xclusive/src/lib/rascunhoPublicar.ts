import { lerLocal, escreverLocal, removerLocal } from '@/lib/armazenamento';

/**
 * Rascunho de publicação guardado quando a sessão expira a meio do envio (401 sem renovação possível).
 * Guarda só texto e escolhas (NÃO os ficheiros: não cabem no armazenamento do navegador). Está ligado ao id da conta: nunca se mostra a outra pessoa.
 * Apaga-se ao publicar, ao descartar, ao sair da conta e ao fim de 7 dias. Todos os acessos passam por `armazenamento.ts` (try/catch, com fallback em memória).
 */
export const CHAVE_RASCUNHO = 'xclusive_rascunho_publicar';
export const VALIDADE_RASCUNHO_MS = 7 * 24 * 60 * 60 * 1000;

export interface DadosRascunho {
  /** Passo em que estava (os ficheiros têm de ser escolhidos de novo, por isso a recuperação abre sempre no passo 1). */
  passo: string;
  legenda: string; localizacao: string;
  audiencia: 'todos' | 'seguidores' | 'subscritores';
  mais18: boolean | null; exclusivo: boolean; preco: string;
  textoConteudo?: string; textoLocalizacao?: string;
}
interface Guardado extends DadosRascunho { v: 1; uid: number; guardadoEm: number }

export function guardarRascunho(uid: number, dados: DadosRascunho, agora = Date.now()): void {
  try { escreverLocal(CHAVE_RASCUNHO, JSON.stringify({ v: 1, uid, guardadoEm: agora, ...dados } satisfies Guardado)); } catch { /* sem armazenamento: o rascunho perde-se, o envio não parte */ }
}

export function apagarRascunho(): void {
  try { removerLocal(CHAVE_RASCUNHO); } catch { /* nada a apagar */ }
}

/** O rascunho DESTA conta, ou null. Rascunho de outra conta, corrompido ou com mais de 7 dias é apagado. Sem conta (uid ausente) não devolve nada nem apaga. */
export function lerRascunho(uid: number | null | undefined, agora = Date.now()): DadosRascunho | null {
  if (uid == null) return null;
  try {
    const bruto = lerLocal(CHAVE_RASCUNHO);
    if (!bruto) return null;
    const r = JSON.parse(bruto) as Partial<Guardado> | null;
    const valido = !!r && r.v === 1 && typeof r.uid === 'number' && typeof r.guardadoEm === 'number' && r.uid === uid && agora - r.guardadoEm <= VALIDADE_RASCUNHO_MS;
    if (!valido) { apagarRascunho(); return null; }
    const { v: _v, uid: _u, guardadoEm: _g, ...dados } = r as Guardado;
    return dados;
  } catch { apagarRascunho(); return null; }
}

export const temRascunho = (uid: number | null | undefined): boolean => lerRascunho(uid) !== null;
