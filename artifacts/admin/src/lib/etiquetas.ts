/**
 * PR 27 — Etiquetas em português (pt-AO) para os valores que o painel mostra: tipos de compra, tipos de notificação, ações de auditoria das colaborações e estados.
 * Regra: nenhum ecrã mostra o valor em bruto do enum; um valor desconhecido (futuro) aparece de forma legível em vez de partir o ecrã.
 */
const legivel = (v: string): string => { const t = String(v).replace(/_/g, ' ').trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : '—'; };
const de = (m: Record<string, string>) => (v: string | null | undefined): string => (v == null ? '—' : (m[v] ?? legivel(v)));

/** Tipo de compra (tabela purchases). */
export const TIPOS_COMPRA: Record<string, string> = {
  subscricao: 'Subscrição', ppv: 'Desbloqueio', gorjeta: 'Gorjeta', bilhete_live: 'Bilhete de live', mensagem_prioritaria: 'Mensagem prioritária',
};
export const etiquetaTipoCompra = de(TIPOS_COMPRA);

/** Tipo de notificação (tabela notifications). */
export const TIPOS_NOTIFICACAO: Record<string, string> = {
  novo_seguidor: 'Novo seguidor', like_post: 'Gosto numa publicação', like_reel: 'Gosto num reel', comentario: 'Comentário', mencao: 'Menção',
  nova_subscricao: 'Nova subscrição', pagamento_recebido: 'Pagamento recebido', sistema: 'Aviso do sistema', gorjeta_recebida: 'Gorjeta recebida', mensagem_prioritaria: 'Mensagem prioritária',
  colab_convite: 'Convite de colaboração', colab_aceite: 'Colaboração aceite', colab_recusado: 'Convite recusado', colab_expirado: 'Convite expirado',
  colab_cancelado: 'Convite cancelado', colab_terminado: 'Colaboração terminada', colab_venda: 'Venda numa colaboração', colab_moderacao: 'Moderação de colaboração',
};
export const etiquetaTipoNotificacao = de(TIPOS_NOTIFICACAO);

/** Ações de auditoria das colaborações e das mensagens prioritárias (as restantes ações ficam como estavam). */
export const ACOES_AUDITORIA: Record<string, string> = {
  colab_convite: 'Convite de colaboração', colab_aceite: 'Colaboração aceite', colab_recusa: 'Convite recusado', colab_cancelamento: 'Convite cancelado',
  colab_expirou: 'Convite expirado', colab_terminada: 'Colaboração terminada', colab_venda: 'Venda numa colaboração', mensagem_prioritaria: 'Mensagem prioritária',
};
/** Etiqueta da ação se for uma das novas; `null` se não for (o ecrã mostra o que já mostrava). */
export const etiquetaAcaoAuditoria = (a: string): string | null => ACOES_AUDITORIA[a] ?? null;

/** Estado da colaboração. */
export const ESTADOS_COLAB: Record<string, string> = {
  pendente: 'Pendente', ativa: 'Ativa', recusada: 'Recusada', expirada: 'Expirada', cancelada: 'Cancelada', terminada: 'Terminada',
};
export const etiquetaEstadoColab = de(ESTADOS_COLAB);

/** Motivo do fim de uma colaboração (colaboracoes.motivo_fim). */
export const MOTIVOS_FIM: Record<string, string> = {
  autora: 'Terminada pela autora', parceira: 'Terminada pela parceira', moderacao: 'Retirada pela moderação', post_apagado: 'Publicação eliminada',
};
export const etiquetaMotivoFim = de(MOTIVOS_FIM);

/** Estado da publicação (posts.estado). `retirado` não é um estado da base de dados: é a retirada pela moderação (retirado_em), que esconde a publicação seja qual for o estado. */
export const ESTADOS_POST: Record<string, string> = {
  publicado: 'Publicada', retido: 'Retida (à espera da parceira)', rascunho: 'Rascunho', encerrado: 'Encerrada', retirado: 'Retirada pela moderação',
};
export const etiquetaEstadoPost = de(ESTADOS_POST);

/** O que o painel diz de uma publicação, coerente com postVisivel(): visível = publicado, não retirado e autor ativo. */
export function situacaoPost(p: { estado: string; retiradoEm?: string | null; autorAtivo?: boolean | null }): { chave: string; etiqueta: string } {
  if (p.retiradoEm) return { chave: 'retirado', etiqueta: ESTADOS_POST.retirado };
  if (p.estado === 'publicado' && p.autorAtivo === false) return { chave: 'autor_suspenso', etiqueta: 'Oculta (conta suspensa)' };
  return { chave: p.estado, etiqueta: etiquetaEstadoPost(p.estado) };
}

export const kz = (v: number | null | undefined): string => `${Number(v ?? 0).toLocaleString('pt-PT', { minimumFractionDigits: 0, maximumFractionDigits: 2, useGrouping: 'always' as never })} Kz`;
