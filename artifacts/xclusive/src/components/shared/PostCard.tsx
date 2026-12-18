import { Post, useLikePost, useUnlikePost, useSavePost, useUnsavePost, useDeletePost, useUpdatePostMais18 } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Heart, MessageCircle, Forward, Bookmark, Flag, Play, Trash2, MoreHorizontal, Link2, Users, ChevronLeft, ChevronRight } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { TipModal } from './TipModal';
import { UnlockPostModal } from '@/components/wallet/UnlockPostModal';
import { SubscribeModal } from '@/components/wallet/SubscribeModal';
import { useMinhasSubscricoes } from '@/hooks/useMinhasSubscricoes';
import { ReportDialog } from '@/components/shared/ReportDialog';
import { CommentsSection } from './CommentsSection';
import { MOCK_COMMENTS } from '@/data/mockComments';
import { getLocalCommentsForPost } from '@/lib/localComments';
import { haTempo } from '@/lib/tempoRelativo';
import { EnqueteCorpo } from './EnqueteCorpo';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

import { VerifiedIcon } from '@/components/shared/VerifiedIcon';
import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { GRUPO_KZ } from '@/lib/formatarKz';
import { EtiquetaColab, outraCriadora } from '@/components/colab/EtiquetaColab';
import { TerminarColabDialog } from '@/components/colab/TerminarColabDialog';
import { useColab } from '@/lib/colab';
interface PostCardProps {
  post: Post;
  onLike?: (postId: number) => void;
  onUnlike?: (postId: number) => void;
  onSave?: (postId: number) => void;
  onUnsave?: (postId: number) => void;
  /** 'feed': publicação contínua (sem cartão: linha divisória entre posts). 'cartao' (por omissão): cartão individual, como no modal de detalhe. */
  variante?: 'feed' | 'cartao';
  /** Colab: o dono do perfil onde o cartão aparece (a etiqueta «Colab com @…» nomeia a outra criadora do ponto de vista dele). */
  perfilDe?: string;
  /** Primeira publicação visível do feed: a imagem carrega já (as outras só quando se aproximam do ecrã). */
  primeira?: boolean;
}

/** Altura máxima da media no feed: nunca mais alta do que o ecrã (vídeo 9:16 incluído). */
export const ALTURA_MAX_MEDIA = 'min(80dvh, 720px)';
/**
 * Estilo da caixa da media: a proporção ORIGINAL (limitada a 9:16–16:9) e, se a altura passaria do máximo, a largura encolhe na mesma proporção e a
 * caixa fica centrada. Assim a imagem/vídeo aparece inteiro (1:1, 4:5, 9:16, 16:9), sem recorte e sem barras.
 */
export function estiloMedia(proporcao: number, noFeed: boolean): React.CSSProperties {
  const larguraMax = noFeed ? '100%' : 'calc(100% - 1.5rem)';
  return { aspectRatio: proporcao, width: `min(${larguraMax}, calc(${ALTURA_MAX_MEDIA} * ${proporcao}))`, marginLeft: 'auto', marginRight: 'auto' };
}

export function PostCard({ post, onLike, onUnlike, onSave, onUnsave, variante = 'cartao', perfilDe, primeira = false }: PostCardProps) {
  const noFeed = variante === 'feed';
  const { user, isSubscribed, isPostUnlocked } = useAuth();
  // Estado real das minhas subscrições (servidor): faz o cartão reagir a subscrever, renovar, cancelar ou expirar.
  useMinhasSubscricoes();
  const { toast } = useToast();

  const queryClient = useQueryClient();
  const { mutate: apiLike } = useLikePost();
  const { mutate: apiUnlike } = useUnlikePost();
  const { mutate: apiSave } = useSavePost();
  const { mutate: apiUnsave } = useUnsavePost();
  const { mutate: apiDeletePost, isPending: isDeletingPost } = useDeletePost();
  const { mutate: apiUpdateMais18, isPending: isUpdatingMais18 } = useUpdatePostMais18();
  // Colab: a etiqueta vem dos dados (post.colaboracao); a ação «Terminar» só existe para as duas criadoras e com o Colab ligado.
  const colab = useColab();
  const [terminarColabAberto, setTerminarColabAberto] = useState(false);
  const euNaColab = !!post.colaboracao && !!user && (post.colaboracao.autora?.id === user.id || post.colaboracao.parceira?.id === user.id);

  function invalidateFeed() {
    queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
    queryClient.invalidateQueries({ queryKey: [`/api/users/${post.autor.username}/posts`] });
  }

  // Depois de desbloquear/subscrever, refaz os pedidos para o servidor devolver os URLs assinados
  // (só para quem tem acesso). Só então o cartão deixa de depender do booleano local.
  async function refreshAccess() {
    const keys = [
      ['/api/feed'],
      ['/api/explore'],
      [`/api/users/${post.autor.username}/posts`],
      [`/api/posts/${post.id}`],
    ];
    await Promise.allSettled(keys.map(queryKey => queryClient.invalidateQueries({ queryKey })));
  }

  // Ligação do post: as publicações não têm página própria, por isso a ligação leva ao perfil do autor.
  const linkDoPost = () => `${window.location.origin}/perfil/${post.autor.username}`;

  async function copiarLigacao() {
    try {
      await navigator.clipboard.writeText(linkDoPost());
      toast({ title: 'Ligação copiada', description: 'A ligação foi copiada para a área de transferência.' });
    } catch {
      toast({ variant: 'destructive', title: 'Não foi possível copiar a ligação' });
    }
  }

  const handleShare = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: post.autor.nomeExibicao || post.autor.username, url: linkDoPost() });
      } catch {
        // utilizador cancelou — sem ação
      }
    } else {
      await copiarLigacao();
    }
  };
  const [isLiked, setIsLiked] = useState(post.curtido);
  const [likesCount, setLikesCount] = useState(post.totalCurtidas);
  const [isSaved, setIsSaved] = useState(post.guardado);
  const [showHeartAnimation, setShowHeartAnimation] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const [gorjetasCount, setGorjetasCount] = useState(0);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentsCount, setCommentsCount] = useState(
    post.totalComentarios + getLocalCommentsForPost(post.id).length,
  );
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [localUnlocked, setLocalUnlocked] = useState(false);
  const [localSubscribed, setLocalSubscribed] = useState(false);
  const lastClickTime = useRef(0);

  const isOwnPost = user?.username === post.autor.username;
  const canDeletePost = user?.id === post.autor.id;
  const isTextPost = post.tipo === 'texto';
  // Carrossel: uma publicação com vários ficheiros mostra um de cada vez (setas, pontos e deslizar). `slide` é o ficheiro visível; com um só ficheiro nada muda.
  const ficheiros = post.media ?? [];
  const nSlides = ficheiros.length;
  const [slide, setSlide] = useState(0);
  const slideAtual = Math.min(slide, Math.max(0, nSlides - 1));
  const noCarrossel = !isTextPost && nSlides > 1;
  // Deslize natural: faixa horizontal com `scroll-snap` nativo (o conteúdo acompanha o dedo e assenta no ficheiro mais próximo). As setas animam o `scrollLeft`
  // (~280 ms, ease-out) e, com «reduzir movimento» ligado no sistema, trocam sem animação. O ficheiro visível (`slide`) segue a posição da faixa: contador e pontos
  // mudam durante o deslize, sem saltos. Todos os ficheiros ficam montados: os vídeos não recarregam ao deslizar.
  const faixaRef = useRef<HTMLDivElement>(null);
  const animacaoRef = useRef<number | null>(null);
  const reduzirMovimento = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const pararAnimacao = () => {
    if (animacaoRef.current !== null) { cancelAnimationFrame(animacaoRef.current); animacaoRef.current = null; if (faixaRef.current) faixaRef.current.style.scrollSnapType = ''; }
  };
  const irParaSlide = (i: number) => {
    const alvo = Math.max(0, Math.min(nSlides - 1, i));
    const el = faixaRef.current;
    if (!el || el.clientWidth === 0) { setSlide(alvo); return; }
    pararAnimacao();
    setSlide(alvo);
    const de = el.scrollLeft, para = alvo * el.clientWidth;
    if (reduzirMovimento() || Math.abs(para - de) < 1) { el.scrollLeft = para; return; }
    el.style.scrollSnapType = 'none';   // o «snap» não pode disputar cada passo da animação
    const t0 = performance.now(), duracao = 280;
    const passo = (agora: number) => {
      const p = Math.min(1, (agora - t0) / duracao);
      el.scrollLeft = de + (para - de) * (1 - Math.pow(1 - p, 3));   // ease-out cúbico
      if (p < 1) animacaoRef.current = requestAnimationFrame(passo);
      else { animacaoRef.current = null; el.style.scrollSnapType = ''; el.scrollLeft = para; }
    };
    animacaoRef.current = requestAnimationFrame(passo);
  };
  /** O dedo (ou a roda) mexeu na faixa: o ficheiro visível passa a ser o mais próximo da posição; durante a animação das setas não se mexe (já está decidido). */
  const aoDeslizar = () => {
    const el = faixaRef.current;
    if (!el || animacaoRef.current !== null || el.clientWidth === 0) return;
    const i = Math.max(0, Math.min(nSlides - 1, Math.round(el.scrollLeft / el.clientWidth)));
    setSlide((atual) => (atual === i ? atual : i));
  };
  useEffect(() => { setSlide(0); pararAnimacao(); if (faixaRef.current) faixaRef.current.scrollLeft = 0; }, [post.id]);
  useEffect(() => () => { if (animacaoRef.current !== null) cancelAnimationFrame(animacaoRef.current); }, []);
  const videosRef = useRef<Map<number, HTMLVideoElement>>(new Map());
  const isVideo = !isTextPost && (noCarrossel ? ficheiros[slideAtual]?.tipo === 'video' : (post.tipo === 'video' || post.media?.[0]?.tipo === 'video'));

  // Adaptive aspect ratio: detected from actual media dimensions
  // Clamped between 9:16 (tall portrait) and 16:9 (wide landscape)
  const [mediaAspect, setMediaAspect] = useState<number | null>(null);
  const handleVideoMeta = (e: React.SyntheticEvent<HTMLVideoElement>, indice = 0) => {
    const v = e.currentTarget;
    if (indice !== 0) return;   // a proporção do cartão é a do 1.º ficheiro; os outros ajustam-se dentro dela
    if (v.videoWidth && v.videoHeight) {
      const ratio = v.videoWidth / v.videoHeight;
      setMediaAspect(Math.min(Math.max(ratio, 9 / 16), 16 / 9));
    }
  };
  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>, indice = 0) => {
    const img = e.currentTarget;
    if (indice !== 0) return;
    if (img.naturalWidth && img.naturalHeight) {
      const ratio = img.naturalWidth / img.naturalHeight;
      setMediaAspect(Math.min(Math.max(ratio, 9 / 16), 16 / 9));
    }
  };

  // Regra de acesso (a mesma do servidor, PR 24): publicação exclusiva COM preço = venda única, só o desbloqueio a abre (nenhuma subscrição);
  // exclusiva SEM preço = só a subscrição. A decisão é do servidor (`post.bloqueado`); aqui só se antecipa o que acabou de acontecer neste cartão.
  const hasSubscription = localSubscribed || isSubscribed(post.autor.username);
  const hasUnlocked = localUnlocked || isPostUnlocked(post.id);
  const precoTxt = post.precoDesbloqueio ? `${Number(post.precoDesbloqueio).toLocaleString('pt-PT', GRUPO_KZ)} Kz` : '';
  // O servidor não envia a legenda de uma publicação exclusiva bloqueada (legendaOculta): texto de substituição, sem desfoque sobre texto real.
  const legendaSubstituta = post.precoDesbloqueio ? `Legenda disponível depois de desbloqueares por ${precoTxt}.` : 'Legenda disponível para subscritores.';

  let isLocked = post.bloqueado ?? (post.exclusivo && !isOwnPost);
  if (isLocked && (post.precoDesbloqueio ? hasUnlocked : hasSubscription)) {
    isLocked = false;
  }
  const feedVideoRef = useRef<HTMLVideoElement>(null);

  // Vídeos do feed: tocam (sem som) só quando estão visíveis, o cartão não está bloqueado e, no carrossel, são o ficheiro ATUAL; o que sai de cena pausa.
  useEffect(() => {
    if (isLocked) return;
    const alvos: Array<[number, HTMLVideoElement]> = noCarrossel ? [...videosRef.current.entries()] : (feedVideoRef.current ? [[0, feedVideoRef.current]] : []);
    if (alvos.length === 0) return;
    const observadores = alvos.map(([i, video]) => {
      const o = new IntersectionObserver(
        ([entry]) => { if (entry.isIntersecting && i === slideAtual) video.play().catch(() => {}); else video.pause(); },
        { threshold: 0.5 },
      );
      o.observe(video);
      return o;
    });
    return () => observadores.forEach((o) => o.disconnect());
  }, [isVideo, isLocked, slideAtual, noCarrossel, nSlides]);

  const handleLikeToggle = () => {
    if (isLiked) {
      setIsLiked(false);
      setLikesCount(prev => prev - 1);
      apiUnlike({ id: post.id }, {
        onSuccess: invalidateFeed,
        onError: () => { setIsLiked(true); setLikesCount(prev => prev + 1); },
      });
      onUnlike?.(post.id);
    } else {
      setIsLiked(true);
      setLikesCount(prev => prev + 1);
      apiLike({ id: post.id }, {
        onSuccess: invalidateFeed,
        onError: () => { setIsLiked(false); setLikesCount(prev => prev - 1); },
      });
      onLike?.(post.id);
    }
  };

  const handleSaveToggle = () => {
    if (isSaved) {
      setIsSaved(false);
      apiUnsave({ id: post.id }, {
        onSuccess: invalidateFeed,
        onError: () => setIsSaved(true),
      });
      onUnsave?.(post.id);
    } else {
      setIsSaved(true);
      apiSave({ id: post.id }, {
        onSuccess: invalidateFeed,
        onError: () => setIsSaved(false),
      });
      onSave?.(post.id);
    }
  };

  const handleMediaClick = () => {
    // Duplo toque na media → gostar
    const now = Date.now();
    if (now - lastClickTime.current < 300) {
      if (!isLiked) {
        setIsLiked(true);
        setLikesCount(prev => prev + 1);
        apiLike({ id: post.id }, {
          onSuccess: invalidateFeed,
          onError: () => { setIsLiked(false); setLikesCount(prev => prev - 1); },
        });
        onLike?.(post.id);
      }
      setShowHeartAnimation(true);
      setTimeout(() => setShowHeartAnimation(false), 1000);
    }
    lastClickTime.current = now;
  };

  const handleTipSuccess = () => {
    setGorjetasCount(c => c + 1);
  };

  // A criadora corrige a marcação +18 do SEU post (o servidor recusa o de outra pessoa).
  const handleToggleMais18 = () => {
    if (!isOwnPost || isUpdatingMais18) return;
    const novo = !post.mais18;
    apiUpdateMais18({ id: post.id, data: { mais18: novo } }, {
      onSuccess: () => {
        invalidateFeed();
        queryClient.invalidateQueries({ queryKey: ['/api/explore'] });
        toast({ title: novo ? 'Publicação marcada como +18' : 'Marca +18 removida' });
      },
      onError: () => {
        toast({ variant: 'destructive', title: 'Não foi possível alterar a marcação +18' });
      },
    });
  };

  const handleDeletePost = () => {
    if (!canDeletePost || isDeletingPost) return;
    const confirmed = window.confirm(
      'Tens a certeza que queres apagar este post? Esta acção é irreversível e remove também a media associada.',
    );
    if (!confirmed) return;

    apiDeletePost({ id: post.id }, {
      onSuccess: () => {
        invalidateFeed();
        queryClient.invalidateQueries({ queryKey: ['/api/explore'] });
        toast({ title: 'Publicação eliminada' });
      },
      onError: (err) => {
        // Conteúdo retirado ou em análise: o servidor explica porquê (eliminacao_bloqueada).
        const bloqueada = (err as { data?: { codigo?: string; error?: string } } | null)?.data;
        if (bloqueada?.codigo === 'eliminacao_bloqueada') {
          toast({ variant: 'destructive', title: 'Não foi possível eliminar a publicação', description: bloqueada.error });
          return;
        }
        toast({ variant: 'destructive', title: 'Não foi possível eliminar a publicação' });
      },
    });
  };

  return (
    <>
      <article className={cn(
        'overflow-hidden w-full',
        noFeed ? 'border-b border-border bg-background' : 'bg-background sm:bg-card sm:border sm:border-border sm:rounded-2xl mb-6 max-w-[640px] mx-auto shadow-none',
      )}>
        {/* Header */}
        <div className={cn('flex items-center justify-between', noFeed ? 'px-4 py-2.5' : 'p-3 sm:p-4')}>
          <Link href={`/perfil/${post.autor.username}`} className="flex min-h-11 min-w-0 items-center gap-3 group">
            <Avatar className={cn('shrink-0 border border-border group-hover:scale-105 transition-transform', noFeed ? 'w-10 h-10' : 'w-11 h-11')}>
              <AvatarImage src={post.autor.avatarUrl || ''} />
              <AvatarFallback>{post.autor.nomeExibicao?.[0] || 'U'}</AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-col">
              <span className={cn('font-bold hover:underline flex items-center gap-1.5', noFeed ? 'text-sm' : 'text-[15px]')}>
                <span className="min-w-0 truncate">{post.autor.username}</span>
                {post.autor.verificado && (
                  <VerifiedIcon className="w-3.5 h-3.5 shrink-0 text-primary fill-current" role="img" aria-label="Verificado" />
                )}
              </span>
              <span className={cn('truncate text-muted-foreground', noFeed ? 'text-xs' : 'text-sm')} data-testid="post-tempo">
                <time dateTime={post.criadoEm}>{haTempo(post.criadoEm)}</time>
                {post.localizacao ? ` · ${post.localizacao}` : ''}
              </span>
            </div>
          </Link>
          <div className="flex shrink-0 items-center gap-1">
            {canDeletePost && isOwnPost && !post.mais18Bloqueado && !post.enquete && (
              <button
                data-testid="alternar-mais18"
                className="min-h-[44px] rounded-md border border-border px-2 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                onClick={handleToggleMais18}
                disabled={isUpdatingMais18}
                title={post.mais18 ? 'Tirar a marca +18 deste post' : 'Marcar este post como +18'}
                aria-label={post.mais18 ? 'Tirar a marca +18 deste post' : 'Marcar este post como +18'}
              >
                {post.mais18 ? 'Tirar +18' : 'Marcar +18'}
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="post-menu"
                  aria-label="Mais opções da publicação"
                  className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {canDeletePost ? (
                  <DropdownMenuItem data-testid="post-eliminar" disabled={isDeletingPost} onSelect={handleDeletePost} className="min-h-[44px] gap-2 text-destructive focus:text-destructive">
                    <Trash2 className="h-4 w-4" aria-hidden="true" /> Eliminar publicação
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem data-testid="post-denunciar" onSelect={() => setReportOpen(true)} className="min-h-[44px] gap-2">
                    <Flag className="h-4 w-4" aria-hidden="true" /> Denunciar
                  </DropdownMenuItem>
                )}
                {colab.ligado && euNaColab && (
                  <DropdownMenuItem data-testid="post-terminar-colab" onSelect={() => setTerminarColabAberto(true)} className="min-h-[44px] gap-2 text-destructive focus:text-destructive">
                    <Users className="h-4 w-4" aria-hidden="true" /> Terminar colaboração
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem data-testid="post-copiar-ligacao" onSelect={copiarLigacao} className="min-h-[44px] gap-2">
                  <Link2 className="h-4 w-4" aria-hidden="true" /> Copiar ligação
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <EtiquetaColab colab={post.colaboracao} de={perfilDe ?? post.autor.username} className={noFeed ? 'px-4' : 'px-3 sm:px-4'} />

        {/* Legenda por cima da imagem (posts de texto já mostram o texto no próprio cartão) */}
        {post.legenda && !isTextPost && (
          <p className={cn('whitespace-pre-wrap break-words text-[15px] leading-snug text-foreground', noFeed ? 'px-4 pb-2.5' : 'px-3 pb-3 sm:px-4')} data-testid="post-legenda">{post.legenda}</p>
        )}
        {post.legendaOculta && isLocked && !isTextPost && (
          <p className={cn('break-words text-[15px] leading-snug text-muted-foreground', noFeed ? 'px-4 pb-2.5' : 'px-3 pb-3 sm:px-4')} data-testid="post-legenda-oculta">{legendaSubstituta}</p>
        )}

        {/* Text post — rendered inline, no media container */}
        {isTextPost ? (
          <div
            className={cn(
              noFeed ? "mx-4 mb-1 rounded-xl px-4 py-4 cursor-pointer select-none relative" : "mx-3 sm:mx-4 mb-1 rounded-2xl px-5 py-5 cursor-pointer select-none relative",
              "bg-gradient-to-br from-secondary/60 to-secondary/30 border border-border/50",
            )}
            onClick={handleMediaClick}
          >
            {/* Locked overlay for text posts */}
            {isLocked && (
              <div className="absolute inset-0 rounded-2xl backdrop-blur-md bg-black/80 dark:bg-black/40 z-10 flex flex-col items-center justify-center p-4 text-center" onClick={e => e.stopPropagation()}>
                {post.precoDesbloqueio ? (
                  <>
                    <div className="w-10 h-10 rounded-full bg-amber-500/20 border border-amber-500/30 flex items-center justify-center mb-3">
                      <svg className="w-5 h-5 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
                    </div>
                    <p className="text-xs text-white/70 mb-3 max-w-[180px]">Conteúdo exclusivo de venda única (também para subscritores).</p>
                    <button onClick={() => setUnlockOpen(true)} className="bg-amber-500 hover:bg-amber-400 text-black font-bold px-4 py-2 rounded-full text-xs transition-colors">
                      Desbloqueia por {precoTxt}
                    </button>
                  </>
                ) : (
                  <>
                    <div className="w-10 h-10 rounded-full bg-primary/20 border border-primary/30 flex items-center justify-center mb-3">
                      <svg className="w-5 h-5 text-primary" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
                    </div>
                    <p className="text-xs text-white/70 mb-3 max-w-[180px]">Exclusivo para subscritores de {post.autor.username}.</p>
                    <button onClick={() => setSubscribeOpen(true)} className="bg-primary hover:bg-primary/90 text-white font-bold px-4 py-2 rounded-full text-xs transition-colors">Subscrever</button>
                  </>
                )}
              </div>
            )}

            <p
              className={cn(
                "whitespace-pre-wrap leading-relaxed break-words",
                post.legendaOculta && isLocked ? "text-base text-muted-foreground" : (post.legenda?.length ?? 0) > 280 ? "text-base" : (post.legenda?.length ?? 0) > 140 ? "text-lg" : "text-xl font-medium",
              )}
              data-testid={post.legendaOculta && isLocked ? 'post-texto-oculto' : undefined}
            >
              {post.legendaOculta && isLocked ? legendaSubstituta : post.legenda}
            </p>

            {/* Exclusive badge for text */}
            {post.exclusivo && (
              <div className="mt-3 inline-flex items-center gap-1 bg-primary/15 text-primary text-[10px] font-bold px-2 py-0.5 rounded-full">
                <svg className="w-2.5 h-2.5" fill="currentColor" viewBox="0 0 20 20"><path d="M10 2l2.5 6.5H19l-5.5 4.5 2 7L10 15.5 4.5 20l2-7L1 8.5h6.5z"/></svg>
                EXCLUSIVO
              </div>
            )}

            {/* Double-click heart */}
            <AnimatePresence>
              {showHeartAnimation && (
                <motion.div initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1.2 }} exit={{ opacity: 0, scale: 1 }} transition={{ duration: 0.3, type: "spring", bounce: 0.5 }} className="absolute z-30 pointer-events-none drop-shadow-2xl text-primary inset-0 flex items-center justify-center">
                  <Heart className="w-20 h-20 fill-current" />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        ) : (
          /* Media — aspect ratio adapts to the actual media dimensions (clamped 9:16 → 16:9) */
          <div
            className={cn(
              "relative bg-secondary flex items-center justify-center overflow-hidden cursor-pointer select-none",
              noFeed ? "w-full" : "mx-3 sm:mx-4 rounded-2xl w-[calc(100%-1.5rem)] sm:w-[calc(100%-2rem)]",
              !mediaAspect && (isVideo ? "aspect-video" : "aspect-[4/5] sm:aspect-square"),
            )}
            style={mediaAspect ? estiloMedia(mediaAspect, noFeed) : undefined}
            onClick={handleMediaClick}
          >
            {isLocked ? (
              <div className="absolute inset-0 backdrop-blur-xl bg-black/80 dark:bg-black/50 z-10 flex flex-col items-center justify-center p-6 text-center" onClick={e => e.stopPropagation()}>
                {post.precoDesbloqueio ? (
                  <>
                    <div className="w-14 h-14 rounded-full bg-amber-500/20 border border-amber-500/30 flex items-center justify-center mb-4">
                      <svg className="w-7 h-7 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
                    </div>
                    <span className="text-[10px] font-bold tracking-widest text-amber-400 uppercase mb-1">Conteúdo Premium</span>
                    <h3 className="text-lg font-bold text-white mb-1">Acesso único</h3>
                    <p className="text-sm text-white/60 mb-5 max-w-[200px]">Venda única: desbloqueia só este post, mesmo que subscrevas.</p>
                    <button onClick={() => setUnlockOpen(true)} className="bg-amber-500 hover:bg-amber-400 text-black font-bold px-6 py-2.5 rounded-full transition-colors shadow-[0_0_24px_rgba(245,158,11,0.35)] text-sm">
                      Desbloqueia por {precoTxt}
                    </button>
                  </>
                ) : (
                  <>
                    <div className="w-14 h-14 rounded-full bg-primary/20 border border-primary/30 flex items-center justify-center mb-4">
                      <svg className="w-7 h-7 text-primary" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
                    </div>
                    <span className="text-[10px] font-bold tracking-widest text-primary uppercase mb-1">Exclusivo para assinantes</span>
                    <h3 className="text-lg font-bold text-white mb-1">Conteúdo bloqueado</h3>
                    <p className="text-sm text-white/60 mb-5 max-w-[200px]">Subscreve {post.autor.username} para teres acesso a todo o conteúdo exclusivo.</p>
                    <button onClick={() => setSubscribeOpen(true)} className="bg-primary hover:bg-primary/90 text-white font-bold px-6 py-2.5 rounded-full transition-colors shadow-[0_0_24px_rgba(255,62,114,0.35)] text-sm">Subscrever</button>
                  </>
                )}
              </div>
            ) : null}

            {(() => {
              const atual = noCarrossel ? ficheiros[slideAtual] : post.media?.[0];
              if (!(atual && atual.url)) {
                return (
                  <div className="w-full h-full bg-gradient-to-br from-secondary to-background flex items-center justify-center">
                    <span className="text-muted-foreground font-medium">Conteúdo não disponível</span>
                  </div>
                );
              }
              if (isLocked || !noCarrossel) {
                return isVideo ? (
                  <>
                    <video key={slideAtual} ref={feedVideoRef} src={atual.url} className="w-full h-full object-contain pointer-events-none" muted loop playsInline onLoadedMetadata={(e) => handleVideoMeta(e, 0)} />
                    <div className="absolute bottom-3 right-3 bg-black/60 backdrop-blur-sm rounded-full p-2 pointer-events-none">
                      <Play className="w-4 h-4 text-white fill-white" />
                    </div>
                  </>
                ) : (
                  <img key={slideAtual} src={atual.url} alt="Post" className="w-full h-full object-contain" loading={primeira && slideAtual === 0 ? undefined : 'lazy'} decoding="async" onLoad={(e) => handleImageLoad(e, 0)} />
                );
              }
              // Carrossel (só publicações com acesso): faixa com deslize nativo, contador, setas de 44 px e pontos. Os cliques nos controlos não contam como duplo toque (gostar).
              return (
                <div
                  className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70"
                  role="group"
                  aria-roledescription="carrossel"
                  aria-label="Ficheiros da publicação"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') { e.preventDefault(); irParaSlide(slideAtual + 1); }
                    else if (e.key === 'ArrowLeft') { e.preventDefault(); irParaSlide(slideAtual - 1); }
                  }}
                >
                  <div
                    ref={faixaRef}
                    className="absolute inset-0 flex snap-x snap-mandatory overflow-x-auto overflow-y-hidden [&::-webkit-scrollbar]:hidden"
                    data-testid="carrossel-faixa"
                    style={{ touchAction: 'pan-x pan-y', overscrollBehaviorX: 'contain', scrollbarWidth: 'none' }}
                    onScroll={aoDeslizar}
                    onTouchStart={pararAnimacao}
                    onPointerDown={pararAnimacao}
                    onWheel={pararAnimacao}
                  >
                    {ficheiros.map((m, i) => (
                      <div
                        key={m.id ?? i}
                        className="relative h-full w-full flex-none snap-start snap-always flex items-center justify-center"
                        data-testid="carrossel-slide"
                        data-ativo={i === slideAtual ? 'true' : 'false'}
                        role="group"
                        aria-roledescription="slide"
                        aria-label={`${i + 1} de ${nSlides}`}
                        aria-hidden={i === slideAtual ? undefined : true}
                      >
                        {!m.url ? (
                          <span className="text-muted-foreground font-medium">Conteúdo não disponível</span>
                        ) : m.tipo === 'video' ? (
                          <>
                            <video
                              ref={(el) => { if (el) videosRef.current.set(i, el); else videosRef.current.delete(i); }}
                              src={m.url} className="w-full h-full object-contain pointer-events-none" muted loop playsInline preload="metadata"
                              onLoadedMetadata={(e) => handleVideoMeta(e, i)}
                            />
                            <div className="absolute bottom-3 right-3 bg-black/60 backdrop-blur-sm rounded-full p-2 pointer-events-none">
                              <Play className="w-4 h-4 text-white fill-white" />
                            </div>
                          </>
                        ) : (
                          <img src={m.url} alt="Post" draggable={false} className="w-full h-full object-contain select-none" loading={primeira && i === 0 ? undefined : 'lazy'} decoding="async" onLoad={(e) => handleImageLoad(e, i)} />
                        )}
                      </div>
                    ))}
                  </div>
                  <span className="pointer-events-none absolute left-3 top-3 z-20 rounded-full bg-black/60 px-2 py-0.5 text-xs font-medium tabular-nums text-white" data-testid="carrossel-contador" aria-live="polite">{slideAtual + 1}/{nSlides}</span>
                  <button type="button" data-testid="carrossel-anterior" aria-label="Ficheiro anterior" disabled={slideAtual === 0} onClick={(e) => { e.stopPropagation(); irParaSlide(slideAtual - 1); }}
                    className="absolute left-1 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white transition-opacity hover:bg-black/70 disabled:pointer-events-none disabled:opacity-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
                    <ChevronLeft className="h-6 w-6" aria-hidden="true" />
                  </button>
                  <button type="button" data-testid="carrossel-seguinte" aria-label="Ficheiro seguinte" disabled={slideAtual === nSlides - 1} onClick={(e) => { e.stopPropagation(); irParaSlide(slideAtual + 1); }}
                    className="absolute right-1 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white transition-opacity hover:bg-black/70 disabled:pointer-events-none disabled:opacity-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
                    <ChevronRight className="h-6 w-6" aria-hidden="true" />
                  </button>
                  <div className="pointer-events-none absolute inset-x-0 bottom-2 z-20 flex items-center justify-center gap-1.5" aria-hidden="true">
                    {ficheiros.map((m, i) => (
                      <span key={m.id ?? i} data-testid="carrossel-ponto" className={cn('h-1.5 rounded-full bg-white shadow transition-all motion-reduce:transition-none', i === slideAtual ? 'w-4 opacity-100' : 'w-1.5 opacity-60')} />
                    ))}
                  </div>
                </div>
              );
            })()}

            {post.exclusivo && (
              <div className="absolute top-3 right-3 bg-primary text-white text-xs font-bold px-2 py-1 rounded-md flex items-center gap-1 shadow-lg z-20">
                <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20"><path d="M10 2l2.5 6.5H19l-5.5 4.5 2 7L10 15.5 4.5 20l2-7L1 8.5h6.5z"/></svg>
                EXCLUSIVO
              </div>
            )}

            <AnimatePresence>
              {showHeartAnimation && (
                <motion.div initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1.2 }} exit={{ opacity: 0, scale: 1 }} transition={{ duration: 0.3, type: "spring", bounce: 0.5 }} className="absolute z-30 pointer-events-none drop-shadow-2xl text-primary">
                  <Heart className="w-24 h-24 fill-current" />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {/* Enquete (post de texto com opções): fora do cartão clicável do texto */}
        {post.enquete && <EnqueteCorpo post={post} />}

        {/* Actions */}
        <div className={cn(noFeed ? 'px-4 pb-1.5 pt-0.5' : 'px-3 pb-2 pt-1 sm:px-4')}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <button onClick={handleLikeToggle} className="group flex min-h-[44px] min-w-[44px] items-center gap-1.5" aria-pressed={isLiked} aria-label={`${isLiked ? 'Retirar gosto' : 'Gostar'}. ${likesCount} ${likesCount === 1 ? 'gosto' : 'gostos'}`} data-testid="post-gostar">
                <Heart className={cn("w-6 h-6 transition-colors group-active:scale-90", isLiked ? "fill-primary text-primary" : "text-foreground hover:text-muted-foreground")} aria-hidden="true" />
                <span className="text-sm font-semibold tabular-nums text-foreground" data-testid="post-gostos">{likesCount.toLocaleString('pt-PT')}</span>
              </button>
              <button onClick={() => setCommentsOpen(v => !v)} className="group flex min-h-[44px] min-w-[44px] items-center gap-1.5" aria-expanded={commentsOpen} aria-label={`Comentários. ${commentsCount} ${commentsCount === 1 ? 'comentário' : 'comentários'}`} data-testid="post-comentarios">
                <MessageCircle className="w-6 h-6 transition-transform group-active:scale-90 text-foreground hover:text-muted-foreground" aria-hidden="true" />
                <span className="text-sm font-semibold tabular-nums text-foreground" data-testid="post-n-comentarios">{commentsCount.toLocaleString('pt-PT')}</span>
              </button>
              <button className="group flex min-h-[44px] min-w-[44px] items-center justify-center" onClick={handleShare} title="Partilhar" aria-label="Partilhar" data-testid="post-partilhar">
                <Forward className="w-6 h-6 transition-transform group-active:scale-90 text-foreground hover:text-muted-foreground" aria-hidden="true" />
              </button>

              {/* Gorjeta — só aparece em posts de outros utilizadores */}
              {!isOwnPost && (
                <button
                  onClick={() => setTipOpen(true)}
                  className="group flex min-h-11 min-w-11 items-center justify-center gap-1"
                  title="Dar gorjeta"
                >
                  <MoneyIcon className={cn(
                    "w-6 h-6 transition-all group-active:scale-90",
                    gorjetasCount > 0
                      ? "text-yellow-600 dark:text-yellow-500 fill-yellow-500/20"
                      : "text-foreground hover:text-yellow-600 dark:hover:text-yellow-500 stroke-[1.5px]"
                  )} />
                  {gorjetasCount > 0 && (
                    <span className="text-xs font-semibold text-yellow-600 dark:text-yellow-500 leading-none">{gorjetasCount}</span>
                  )}
                </button>
              )}
            </div>
            <button onClick={handleSaveToggle} className="group flex min-h-[44px] min-w-[44px] items-center justify-center" aria-pressed={isSaved} aria-label={isSaved ? 'Remover dos guardados' : 'Guardar'} data-testid="post-guardar">
              <Bookmark className={cn("w-6 h-6 transition-transform group-active:scale-90", isSaved ? "fill-foreground text-foreground" : "text-foreground hover:text-muted-foreground")} aria-hidden="true" />
            </button>
          </div>

          {/* Comments link */}
          {commentsCount > 0 && (
            <button onClick={() => setCommentsOpen(v => !v)} className="text-sm text-muted-foreground mb-1 hover:text-foreground">
              {commentsOpen ? 'Ocultar comentários' : `Ver todos os ${commentsCount} comentários`}
            </button>
          )}

        </div>

        {/* Inline comments, embutidas no próprio card (não é um pop-up) */}
        <CommentsSection
          open={commentsOpen}
          postId={post.id}
          postAuthorUsername={post.autor.username}
          seedComments={MOCK_COMMENTS[post.id] || []}
          onCommentAdded={() => setCommentsCount(c => c + 1)}
        />
      </article>

      {/* Tip Modal */}
      <TipModal
        open={tipOpen}
        onClose={() => setTipOpen(false)}
        creator={{
          username: post.autor.username,
          nomeExibicao: post.autor.nomeExibicao || null,
          avatarUrl: post.autor.avatarUrl || null,
          verificado: post.autor.verificado ?? false,
        }}
        postId={post.id}
        onTipSent={handleTipSuccess}
      />

      {euNaColab && post.colaboracao && (
        <TerminarColabDialog aberto={terminarColabAberto} colabId={post.colaboracao.id} outra={outraCriadora(post.colaboracao, user?.username) ?? ''} onFechar={() => setTerminarColabAberto(false)} />
      )}
      <ReportDialog open={reportOpen} onClose={() => setReportOpen(false)} targetType="post" targetId={post.id} />

      {/* Unlock Modal (pay-per-view) */}
      {post.precoDesbloqueio && (
        <UnlockPostModal
          open={unlockOpen}
          onClose={() => setUnlockOpen(false)}
          postId={post.id}
          creatorUsername={post.autor.username}
          creatorNome={post.autor.nomeExibicao || post.autor.username}
          preco={Number(post.precoDesbloqueio)}
          onUnlocked={async () => { await refreshAccess(); setLocalUnlocked(true); }}
        />
      )}

      {/* Subscribe Modal */}
      {!post.precoDesbloqueio && (
        <SubscribeModal
          open={subscribeOpen}
          onClose={() => setSubscribeOpen(false)}
          creatorUsername={post.autor.username}
          creatorNome={post.autor.nomeExibicao || post.autor.username}
          creatorAvatar={post.autor.avatarUrl || null}
          creatorVerificado={post.autor.verificado ?? false}
          onSubscribed={async () => { await refreshAccess(); setLocalSubscribed(true); }}
        />
      )}
    </>
  );
}
