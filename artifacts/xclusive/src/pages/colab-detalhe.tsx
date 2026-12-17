import { useState } from 'react';
import { Link, useParams, useLocation } from 'wouter';
import { ArrowLeft, Clock, Lock } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useGetColab, useAcceptColab, useDeclineColab, useCancelColab, usePublishColabDraft } from '@workspace/api-client-react';
import { FeedHeader } from '@/components/feed/FeedHeader';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { ResumoDivisao } from '@/components/colab/ResumoDivisao';
import { TerminarColabDialog, invalidarColab } from '@/components/colab/TerminarColabDialog';
import { ReenviarConviteDialog } from '@/components/colab/ReenviarConviteDialog';
import { ESTADOS_COLAB, kz, tempoRestante, textoErroColab, useColab } from '@/lib/colab';
import NotFound from '@/pages/not-found';

type Acao = 'aceitar' | 'recusar' | 'cancelar';
const btn = 'min-h-[44px] rounded-full px-5 text-sm font-bold transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const btnPrim = `${btn} bg-primary text-primary-foreground hover:bg-primary/90`;
const btnSec = `${btn} border border-border bg-background font-semibold text-foreground hover:bg-secondary`;
const btnPerigo = `${btn} border border-destructive/50 bg-background text-destructive hover:bg-destructive/10`;

/** Detalhe de uma colaboração: pré-visualização da publicação retida (as duas partes veem tudo), estado, divisão e as ações possíveis. */
export default function ColabDetalhe() {
  const colab = useColab();
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const q = useGetColab(id, { query: { enabled: colab.ligado && Number.isFinite(id), retry: false, refetchOnWindowFocus: false } as never });
  const aceitar = useAcceptColab();
  const recusar = useDeclineColab();
  const cancelar = useCancelColab();
  const publicar = usePublishColabDraft();
  const [dialogo, setDialogo] = useState<Acao | null>(null);
  const [terminar, setTerminar] = useState(false);
  const [reenviar, setReenviar] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  if (colab.carregando) return <div><FeedHeader titulo="Colaboração" semMenu /><div className="p-4" role="status" aria-busy="true"><div className="h-40 animate-pulse rounded-xl bg-secondary" /></div></div>;
  if (!colab.ligado || !Number.isFinite(id)) return <NotFound />;
  if (q.isLoading) return <div><FeedHeader titulo="Colaboração" semMenu /><div className="p-4" role="status" aria-busy="true"><div className="h-40 animate-pulse rounded-xl bg-secondary" /></div></div>;
  if (q.isError || !q.data) {
    return (
      <div><FeedHeader titulo="Colaboração" semMenu />
        <div role="alert" className="px-6 py-12 text-center" data-testid="colab-detalhe-erro">
          <p className="mb-3 text-sm text-muted-foreground">{textoErroColab(q.error, 'Não foi possível abrir esta colaboração.')}</p>
          <Link href="/colab" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary hover:underline">Voltar às colaborações</Link>
        </div>
      </div>
    );
  }
  const c = q.data;
  const souAutora = c.papel === 'autora';
  const outra = souAutora ? c.parceira : c.autora;
  const post = c.postCompleto ?? null;
  const resumo = c.post ?? null;
  const rascunho = !['pendente', 'ativa'].includes(c.estado) && resumo?.estado === 'rascunho';
  const preco = (post?.precoDesbloqueio ?? resumo?.precoDesbloqueio) ?? null;

  const correr = async (fn: () => Promise<unknown>, fim?: () => void) => {
    setErro(null); setAviso(null);
    try { await fn(); await invalidarColab(qc); fim?.(); } catch (e) { setErro(textoErroColab(e)); }
    setDialogo(null);
  };
  const ocupado = aceitar.isPending || recusar.isPending || cancelar.isPending || publicar.isPending;

  return (
    <div data-testid="colab-detalhe" data-estado={c.estado}>
      <FeedHeader titulo="Colaboração" semMenu />
      <div className="space-y-4 px-4 py-4">
        <Link href="/colab" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Todas as colaborações</Link>

        <div className="flex items-center gap-3">
          <Avatar className="h-12 w-12 shrink-0"><AvatarImage src={outra?.avatarUrl ?? ''} /><AvatarFallback>{outra?.username?.[0]?.toUpperCase() ?? '?'}</AvatarFallback></Avatar>
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold" data-testid="colab-detalhe-titulo">{souAutora ? 'Convite para' : 'Convite de'} <Link href={`/perfil/${outra?.username ?? ''}`} className="hover:underline">@{outra?.username}</Link></h2>
            <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
              <span className="rounded-full bg-secondary px-2 py-0.5 font-semibold text-foreground" data-testid="colab-detalhe-estado">{ESTADOS_COLAB[c.estado]}</span>
              {c.estado === 'pendente' && <span className="inline-flex items-center gap-1" data-testid="colab-detalhe-tempo"><Clock className="h-3 w-3" aria-hidden="true" />{tempoRestante(c.expiraEm)}</span>}
            </p>
          </div>
        </div>

        {post && (
          <div className="overflow-hidden rounded-2xl border border-border" data-testid="colab-previa">
            {c.previa && <p className="border-b border-border bg-secondary/50 px-3 py-2 text-xs font-semibold text-muted-foreground">Pré-visualização: a publicação só sai quando {souAutora ? `@${outra?.username} aceitar` : 'aceitares'}.</p>}
            {(post.media ?? []).length > 0 && (
              <div className="grid grid-cols-2 gap-[2px] bg-background">
                {(post.media ?? []).slice(0, 4).map((m, i) => (
                  m.url ? (m.tipo === 'video'
                    ? <video key={i} src={`${m.url}#t=0.1`} controls playsInline preload="metadata" className="aspect-square w-full bg-secondary object-cover" />
                    : <img key={i} src={m.url} alt={`Ficheiro ${i + 1} da publicação`} loading="lazy" className="aspect-square w-full bg-secondary object-cover" />)
                  : <span key={i} className="flex aspect-square items-center justify-center bg-secondary text-muted-foreground"><Lock className="h-6 w-6" aria-hidden="true" /></span>
                ))}
              </div>
            )}
            {post.legenda && <p className="whitespace-pre-wrap break-words px-3 py-3 text-sm" data-testid="colab-previa-legenda">{post.legenda}</p>}
            <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground" data-testid="colab-previa-acesso">{post.exclusivo ? (preco ? `Venda única: ${kz(preco)}` : 'Só para subscritores') : 'Gratuita'}</p>
          </div>
        )}

        <ResumoDivisao pct={c.percentagemParceira} parceira={souAutora ? (c.parceira?.username ?? '') : (c.autora?.username ?? '')} quem={souAutora ? 'autora' : 'parceira'} preco={souAutora ? preco : null} />

        {erro && <p role="alert" data-testid="colab-detalhe-acao-erro" className="text-sm text-destructive">{erro}</p>}
        {aviso && <p role="status" data-testid="colab-detalhe-aviso" className="text-sm text-muted-foreground">{aviso}</p>}

        <div className="flex flex-wrap gap-2" data-testid="colab-acoes">
          {c.estado === 'pendente' && !souAutora && (<>
            <button type="button" className={btnPrim} disabled={ocupado} data-testid="colab-aceitar" onClick={() => setDialogo('aceitar')}>Aceitar convite</button>
            <button type="button" className={btnSec} disabled={ocupado} data-testid="colab-recusar" onClick={() => setDialogo('recusar')}>Recusar</button>
          </>)}
          {c.estado === 'pendente' && souAutora && <button type="button" className={btnSec} disabled={ocupado} data-testid="colab-cancelar" onClick={() => setDialogo('cancelar')}>Cancelar convite</button>}
          {c.estado === 'ativa' && <button type="button" className={btnPerigo} data-testid="colab-terminar" onClick={() => setTerminar(true)}>Terminar colaboração</button>}
          {rascunho && souAutora && resumo && (<>
            <button type="button" className={btnPrim} disabled={ocupado} data-testid="colab-publicar-sozinha" onClick={() => { void correr(() => publicar.mutateAsync({ id: resumo.id }), () => setAviso('Publicação enviada para o teu perfil.')); }}>Publicar sozinha</button>
            <button type="button" className={btnSec} disabled={ocupado} data-testid="colab-reenviar" onClick={() => setReenviar(true)}>Reenviar convite</button>
          </>)}
        </div>
        {rascunho && souAutora && <p className="text-xs text-muted-foreground">A publicação voltou para os teus rascunhos. Podes publicá-la sozinha ou convidar outra vez.</p>}
      </div>

      <AlertDialog open={dialogo !== null} onOpenChange={(o) => { if (!o && !ocupado) setDialogo(null); }}>
        <AlertDialogContent data-testid="colab-acao-dialogo" className="max-h-[90vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{dialogo === 'aceitar' ? 'Aceitar este convite?' : dialogo === 'recusar' ? 'Recusar este convite?' : 'Cancelar este convite?'}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-left">
                {dialogo === 'aceitar' && <>
                  <p>A publicação sai no teu perfil e no de @{c.autora?.username}. Depois de aceitares, a divisão já não muda.</p>
                  <ResumoDivisao pct={c.percentagemParceira} parceira={c.autora?.username ?? ''} quem="parceira" />
                </>}
                {dialogo === 'recusar' && <p>A publicação volta para os rascunhos de @{c.autora?.username}, que pode publicá-la sozinha.</p>}
                {dialogo === 'cancelar' && <p>A publicação volta para os teus rascunhos. Podes publicá-la sozinha ou convidar outra criadora.</p>}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-2">
            <button type="button" className={btnSec} disabled={ocupado} data-testid="colab-acao-voltar" onClick={() => setDialogo(null)}>Voltar</button>
            <button type="button" className={dialogo === 'aceitar' ? btnPrim : btnPerigo} disabled={ocupado} data-testid="colab-acao-confirmar"
              onClick={() => { void correr(() => dialogo === 'aceitar' ? aceitar.mutateAsync({ id }) : dialogo === 'recusar' ? recusar.mutateAsync({ id }) : cancelar.mutateAsync({ id }), () => { if (dialogo !== 'aceitar') setLocation('/colab'); }); }}>
              {ocupado ? 'A guardar…' : dialogo === 'aceitar' ? 'Aceitar' : dialogo === 'recusar' ? 'Recusar convite' : 'Cancelar convite'}
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <TerminarColabDialog aberto={terminar} colabId={id} outra={outra?.username ?? ''} onFechar={() => setTerminar(false)} />
      {resumo && <ReenviarConviteDialog aberto={reenviar} postId={resumo.id} inicial={c.parceira ? { id: c.parceira.id, username: c.parceira.username, nomeExibicao: c.parceira.nomeExibicao, avatarUrl: c.parceira.avatarUrl ?? null } : null} pctInicial={c.percentagemParceira} onFechar={() => setReenviar(false)} onConcluido={() => setLocation('/colab')} />}
    </div>
  );
}
