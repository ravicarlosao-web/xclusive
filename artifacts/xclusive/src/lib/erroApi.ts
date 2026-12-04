/**
 * Tradutor único dos erros da API para os ecrãs de entrada (login, registo, recuperar/redefinir palavra-passe, verificação de email, onboarding).
 * A pessoa nunca vê códigos HTTP («HTTP 401 Unauthorized: …») nem textos técnicos («Failed to fetch», «Dados inválidos»): só português claro.
 * Mensagens do servidor (já em português e pensadas para a pessoa, ex.: «Tens de ter pelo menos 18 anos…») passam; o resto traduz-se por estado.
 */
import { LIMITE_UPLOAD_MB } from '@/lib/limitesUpload';
export type ContextoErro = 'login' | 'geral';

export const MSG_ERRO = {
  credenciais: 'Email ou palavra-passe incorretos.',
  sessao: 'A tua sessão terminou. Entra novamente.',
  semLigacao: 'Sem ligação à internet. Verifica a ligação e tenta novamente.',
  tempo: 'O pedido demorou demasiado. Verifica a ligação e tenta novamente.',
  demasiadosPedidos: 'Demasiadas tentativas. Tenta novamente daqui a pouco.',
  servidor: 'Algo correu mal do nosso lado. Tenta novamente.',
  dadosInvalidos: 'Os dados enviados não são válidos. Verifica e tenta novamente.',
  semPermissao: 'Não tens permissão para fazer isto.',
  generica: 'Não foi possível concluir. Tenta novamente.',
  tipoFicheiro: 'Este tipo de ficheiro não é suportado. Usa fotos (JPG, PNG, WEBP, GIF) ou vídeos (MP4, MOV, WEBM).',
  ficheiroGrande: `Os ficheiros são demasiado grandes para enviar de uma vez. Envia menos ficheiros ou ficheiros mais pequenos (máximo ${LIMITE_UPLOAD_MB} MB cada).`,
} as const;

/** Textos que denunciam um erro técnico (nunca se mostram). */
const TECNICO = /HTTP\s*\d{3}|Unauthorized|Forbidden|Bad Request|Not Found|Internal Server|Gateway|Failed to fetch|NetworkError|Load failed|AbortError|TypeError|ApiError|SyntaxError|Dados inválidos|Invalid input|Too (big|small)|<\/?html|undefined|\[object|\bnull\b|ECONN|ETIMEDOUT/i;

interface ErroDaApi { status?: number; name?: string; message?: string; data?: { error?: unknown; esperarSegundos?: unknown } | null; response?: { status?: number }; headers?: { get?: (nome: string) => string | null } | null; tempoEsgotado?: boolean }

/** Erro de «tempo esgotado» criado pelos ecrãs (ex.: registo com limite de 20 s). */
export class TempoEsgotadoError extends Error { readonly tempoEsgotado = true; constructor() { super('tempo esgotado'); this.name = 'TempoEsgotadoError'; } }

function textoDoServidor(e: ErroDaApi): string | null {
  const t = e.data?.error;
  return typeof t === 'string' && t.trim() !== '' && t.length <= 200 && !TECNICO.test(t) ? t : null;
}

/** «1 minuto», «15 minutos», «2 horas»: o mesmo arredondamento do servidor (lib/limitesAuth.ts). */
export function textoEspera(segundos: number): string {
  const min = Math.max(1, Math.ceil(segundos / 60));
  if (min === 1) return '1 minuto';
  if (min <= 90) return `${min} minutos`;
  const h = Math.ceil(min / 60);
  return h === 1 ? '1 hora' : `${h} horas`;
}

/** Segundos de espera de um 429: `esperarSegundos` do corpo ou o cabeçalho `Retry-After`; `null` se não vier nenhum. */
function esperaDe(e: ErroDaApi): number | null {
  const d = e.data?.esperarSegundos;
  if (typeof d === 'number' && Number.isFinite(d) && d > 0) return d;
  const h = Number(e.headers?.get?.('retry-after') ?? NaN);
  return Number.isFinite(h) && h > 0 ? h : null;
}

export function mensagemDeErro(err: unknown, contexto: ContextoErro = 'geral'): string {
  const e = (err && typeof err === 'object' ? err : {}) as ErroDaApi;
  const estado = typeof e.status === 'number' ? e.status : typeof e.response?.status === 'number' ? e.response.status : undefined;
  if (e.tempoEsgotado || e.name === 'AbortError' || e.name === 'TimeoutError') return MSG_ERRO.tempo;
  if (estado === undefined) {
    // Sem resposta do servidor: sem ligação (fetch falhou) ou o aviso «não foi possível contactar o servidor» do AuthContext.
    return e instanceof TypeError || /fetch|network|servidor|ligação|offline|load failed/i.test(String(e.message ?? '')) ? MSG_ERRO.semLigacao : MSG_ERRO.generica;
  }
  if (estado === 401) return contexto === 'login' ? MSG_ERRO.credenciais : MSG_ERRO.sessao;
  if (estado === 408 || estado === 504) return MSG_ERRO.tempo;
  if (estado === 429) { const s = esperaDe(e); return s ? `Demasiadas tentativas. Tenta novamente daqui a ${textoEspera(s)}.` : MSG_ERRO.demasiadosPedidos; }
  if (estado >= 500) return MSG_ERRO.servidor;
  if (estado === 415) return textoDoServidor(e) ?? MSG_ERRO.tipoFicheiro;   // upload: tipo real não suportado (inclui HEIC)
  if (estado === 413) return textoDoServidor(e) ?? MSG_ERRO.ficheiroGrande;
  if (estado === 403) return textoDoServidor(e) ?? MSG_ERRO.semPermissao;
  if (estado === 400 || estado === 409 || estado === 422 || estado === 404) return textoDoServidor(e) ?? (estado === 404 ? MSG_ERRO.generica : MSG_ERRO.dadosInvalidos);
  return MSG_ERRO.generica;
}
