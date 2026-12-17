import { useEffect } from 'react';
import { GRUPO_KZ } from '@/lib/formatarKz';
import { useGetMyColabSettings, getGetMyColabSettingsQueryKey } from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';

/**
 * PR 25 — Colab (parte ecrã). Tudo o que é novo só aparece com o interruptor global LIGADO (servidor: platform_settings.colab_ativo); desligado, as rotas respondem 403
 * «funcionalidade_desligada» e nenhum ecrã, botão ou texto de Colab aparece.
 *
 * Como o site sabe o estado do interruptor: não há nenhum endpoint que o diga sem pedir (LACUNA registada no relatório do PR). Segue-se o padrão das mensagens prioritárias: uma
 * ÚNICA pergunta ao servidor (`GET /users/me/colab`), feita SÓ por criadoras verificadas (as únicas que usam o Colab: convidam, recebem convites e mudam a definição). Um fã, uma conta
 * pessoal ou uma criadora por verificar NUNCA faz pedidos de Colab. Quando o servidor diz «desligado», a resposta guarda-se 10 minutos na sessão do navegador (uma só falha por sessão,
 * não uma por página).
 */
export const COLAB_OMISSAO = { percentagemMin: 10, percentagemMax: 90, passo: 5, omissao: 50, validadeDias: 7, maxPendentes: 10 } as const;

const CHAVE_CACHE = 'xc-colab-desligado';
const VALIDADE_CACHE_MS = 10 * 60_000;

const desligadoEmCache = (): boolean => {
  try { const v = sessionStorage.getItem(CHAVE_CACHE); return !!v && Date.now() - Number(v) < VALIDADE_CACHE_MS; } catch { return false; }
};
const guardarDesligado = (): void => { try { sessionStorage.setItem(CHAVE_CACHE, String(Date.now())); } catch { /* sem armazenamento: só pergunta de novo */ } };

const statusDe = (e: unknown): number | undefined => (e as { status?: number } | null)?.status;
const codigoDe = (e: unknown): string | undefined => (e as { data?: { codigo?: string } } | null)?.data?.codigo;
/** O servidor respondeu «funcionalidade desligada» (403)? */
export const colabDesligado = (e: unknown): boolean => statusDe(e) === 403 && codigoDe(e) === 'funcionalidade_desligada';

/** A conta pode usar o Colab (criadora verificada)? */
export function useElegivelColab(): boolean {
  const { user } = useAuth();
  return user?.tipoConta === 'criador' && !!user.verificado;
}

/**
 * O Colab está disponível para esta conta? `ligado` só é verdadeiro se for criadora verificada E o interruptor global estiver ligado.
 * `aceitaConvites` = a definição «Aceitar convites de colaboração» (ligada por omissão).
 */
export function useColab() {
  const elegivel = useElegivelColab();
  const q = useGetMyColabSettings({
    query: { queryKey: getGetMyColabSettingsQueryKey(), enabled: elegivel && !desligadoEmCache(), retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false },
  });
  useEffect(() => { if (q.isError && colabDesligado(q.error)) guardarDesligado(); }, [q.isError, q.error]);
  const l = q.data?.limites;
  return {
    ligado: elegivel && q.isSuccess,
    carregando: elegivel && !desligadoEmCache() && q.isLoading,
    aceitaConvites: q.data?.aceitaConvites ?? true,
    limites: { percentagemMin: l?.percentagemMin ?? COLAB_OMISSAO.percentagemMin, percentagemMax: l?.percentagemMax ?? COLAB_OMISSAO.percentagemMax, passo: l?.passo ?? COLAB_OMISSAO.passo, omissao: l?.omissao ?? COLAB_OMISSAO.omissao, validadeDias: l?.validadeDias ?? COLAB_OMISSAO.validadeDias },
    refazer: () => q.refetch(),
  };
}

/** Mensagem em português (pt-AO) para o que o servidor responde nas rotas de Colab; o texto do servidor serve de reserva. */
export function textoErroColab(e: unknown, generico = 'Não foi possível concluir. Tenta novamente.'): string {
  const cod = codigoDe(e);
  const data = (e as { data?: { error?: unknown } } | null)?.data;
  switch (cod) {
    case 'funcionalidade_desligada': return 'As colaborações não estão disponíveis de momento.';
    case 'parceira_indisponivel': return 'Não é possível convidar esta criadora.';
    case 'convites_desligados': return 'Esta criadora não está a receber convites de colaboração.';
    case 'propria_conta': return 'Não podes convidar a tua própria conta.';
    case 'limite_convites': return 'Já tens 10 convites pendentes. Espera por uma resposta ou cancela algum.';
    case 'convite_pendente_par': return 'Já tens um convite pendente para esta criadora.';
    case 'percentagem_invalida': return 'A percentagem da parceira tem de ser um múltiplo de 5 entre 10 e 90.';
    case 'tipo_acesso_invalido': return 'Numa colaboração, a publicação é gratuita ou tem preço de desbloqueio. «Só para subscritores» sem preço e as enquetes não são possíveis.';
    case 'convite_expirado': return 'Este convite expirou.';
    case 'convite_indisponivel': return 'Este convite já não está disponível.';
    case 'convite_nao_encontrado': case 'colab_nao_encontrada': return 'Convite não encontrado.';
    case 'ja_aceite': return 'A parceira já aceitou: para sair, termina a colaboração.';
    case 'colab_nao_ativa': return 'Esta colaboração já não está ativa.';
    case 'nao_e_rascunho': return 'Esta publicação já não é um rascunho.';
    case 'convite_em_curso': return 'Esta publicação já tem um convite em curso.';
    case 'so_criadoras_verificadas': return 'Só as criadoras verificadas têm colaborações.';
    default: return data && typeof data.error === 'string' && data.error ? data.error : generico;
  }
}

/** Percentagens possíveis da parceira (10 a 90, de 5 em 5). */
export const PERCENTAGENS = Array.from({ length: (COLAB_OMISSAO.percentagemMax - COLAB_OMISSAO.percentagemMin) / COLAB_OMISSAO.passo + 1 }, (_, i) => COLAB_OMISSAO.percentagemMin + i * COLAB_OMISSAO.passo);

export const kz = (v: number): string => `${v.toLocaleString('pt-AO', { ...GRUPO_KZ, maximumFractionDigits: 2 })} Kz`;

/**
 * Exemplo de divisão (o que o servidor faz: a percentagem aplica-se ao LÍQUIDO, depois da comissão da plataforma; a parceira recebe o arredondamento para baixo, o resto fica com a autora).
 * `taxa` = comissão em % (da autora; opcional: sem ela só se mostra a divisão do líquido).
 */
export function dividirExemplo(valor: number, pct: number, taxa?: number | null) {
  const valorCent = Math.round(valor * 100);
  const comissaoCent = typeof taxa === 'number' ? Math.floor((valorCent * Math.round(taxa * 100) + 5000) / 10000) : 0;
  const liquidoCent = valorCent - comissaoCent;
  const parceiraCent = Math.floor((liquidoCent * pct) / 100);
  return { comissao: comissaoCent / 100, liquido: liquidoCent / 100, parceira: parceiraCent / 100, autora: (liquidoCent - parceiraCent) / 100 };
}

/** Texto de «tempo restante» de um convite pendente. */
export function tempoRestante(expiraEm: string, agora: number = Date.now()): string {
  const ms = new Date(expiraEm).getTime() - agora;
  if (!Number.isFinite(ms) || ms <= 0) return 'Expirado';
  const horas = Math.floor(ms / 3_600_000);
  if (horas < 1) return 'Expira em menos de 1 hora';
  if (horas < 24) return `Expira em ${horas} ${horas === 1 ? 'hora' : 'horas'}`;
  const dias = Math.floor(horas / 24);
  return `Expira em ${dias} ${dias === 1 ? 'dia' : 'dias'}`;
}

export const ESTADOS_COLAB: Record<string, string> = { pendente: 'Pendente', ativa: 'Ativa', recusada: 'Recusada', expirada: 'Expirada', cancelada: 'Cancelada', terminada: 'Terminada' };
