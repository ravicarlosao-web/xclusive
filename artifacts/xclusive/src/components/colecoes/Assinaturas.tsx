import { useState } from 'react';
import { Link } from 'wouter';
import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Loader2, Lock, MessageCircle, MoreVertical, Settings, Share2 } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { getMinhasAssinaturas, useCreateConversation, type AssinaturaItem, type AssinaturaCriadora } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { VerifiedIcon } from '@/components/shared/VerifiedIcon';
import { SubscribeModal } from '@/components/wallet/SubscribeModal';
import { formatarData, kz } from '@/lib/subscricoes';
import { useToast } from '@/hooks/use-toast';
import { textoErroServidor } from '@/components/mensagens/bloqueio';
import { useLocation } from 'wouter';
import { cn } from '@/lib/utils';

type Filtro = 'todos' | 'ativas' | 'expiradas';
const ROTULOS: Record<Filtro, string> = { todos: 'Todos', ativas: 'Ativas', expiradas: 'Expiradas' };

/** Texto do estado, conforme os estados reais do servidor (ativa, cancelada com acesso até uma data, expirada). */
export function textoEstado(i: Pick<AssinaturaItem, 'estado' | 'renovaEm' | 'acessoAte'>): string {
  if (i.estado === 'ativa') return i.renovaEm ? `Ativa, renova a ${formatarData(i.renovaEm)}` : 'Ativa';
  if (i.estado === 'cancelada') return i.acessoAte ? `Cancelada, acesso até ${formatarData(i.acessoAte)}` : 'Cancelada';
  return 'Expirada';
}

/** «11 dez» (sem o ponto da abreviatura). */
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const dataCurta = (iso: string): string => { const d = new Date(iso); return `${d.getDate()} ${MESES[d.getMonth()]}`; };

function CartaoAssinatura({ item: i, criadora: c, onSubscrever }: { item: AssinaturaItem; criadora: AssinaturaCriadora; onSubscrever: () => void }) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const conversa = useCreateConversation();
  const [capaFalhou, setCapaFalhou] = useState(false);
  const perfil = `/perfil/${c.username}`;
  const foco = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

  async function copiar() {
    try { await navigator.clipboard.writeText(`${window.location.origin}${perfil}`); toast({ title: 'Ligação copiada', description: 'A ligação foi copiada para a área de transferência.' }); }
    catch { toast({ variant: 'destructive', title: 'Não foi possível copiar a ligação' }); }
  }
  async function mensagem() {
    if (conversa.isPending) return;
    try { const r = await conversa.mutateAsync({ data: { participanteId: c.id } }); setLocation(`/mensagens/${r.id}`); }
    catch (e) { toast({ variant: 'destructive', title: 'Não foi possível abrir a conversa', description: textoErroServidor(e, 'Tenta novamente dentro de instantes.') }); }
  }

  const expirada = i.estado === 'expirada';
  const preco = i.gratuita ? 'Gratuita' : i.precoMensal != null ? `${kz(i.precoMensal)}/mês` : null;
  const esquerda = i.estado === 'ativa' ? 'Subscrição ativa' : i.estado === 'cancelada' ? 'Cancelada' : 'Expirada';
  const direita = i.estado === 'cancelada' ? (i.acessoAte ? `Acesso até ${dataCurta(i.acessoAte)}` : null) : expirada ? null : preco;
  const iconeBtn = cn('flex h-11 w-11 items-center justify-center rounded-full text-white transition-colors hover:bg-black/40', foco);
  return (
    <article className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card" data-testid="cartao-assinatura">
      <div className={cn('relative h-[100px] shrink-0', !(c.capaUrl && !capaFalhou) && 'bg-gradient-to-br from-primary/20 via-secondary to-muted')} data-testid="cartao-faixa">
        <Link href={perfil} tabIndex={-1} aria-hidden="true" className="absolute inset-0 block" data-testid="cartao-capa-link">
          {c.capaUrl && !capaFalhou && <img src={c.capaUrl} alt="" loading="lazy" className="h-full w-full object-cover" onError={() => setCapaFalhou(true)} data-testid="cartao-capa" />}
        </Link>
        {c.online && <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-3 pb-1.5 pt-6 pl-[110px] text-xs font-semibold text-white" data-testid="cartao-online-texto">Online agora</span>}
        <div className="absolute right-1 top-1 flex items-center">
          <button type="button" onClick={() => { void copiar(); }} aria-label={`Partilhar o perfil de ${c.nomeExibicao} (copiar ligação)`} data-testid="cartao-partilhar" className={iconeBtn}>
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/45"><Share2 className="h-4 w-4" aria-hidden="true" /></span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={`Mais opções da assinatura de ${c.nomeExibicao}`} data-testid="cartao-menu" className={iconeBtn}>
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/45"><MoreVertical className="h-4 w-4" aria-hidden="true" /></span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem data-testid="cartao-gerir" onSelect={() => setLocation('/definicoes?aba=subscricoes')} className="min-h-[44px] gap-2"><Settings className="h-4 w-4" aria-hidden="true" />Gerir subscrição</DropdownMenuItem>
              <DropdownMenuItem data-testid="cartao-copiar" onSelect={() => { void copiar(); }} className="min-h-[44px] gap-2"><Link2 className="h-4 w-4" aria-hidden="true" />Copiar ligação do perfil</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex flex-1 flex-col px-4 pb-4">
        <div className="-mt-11 flex items-start gap-3">
          <Link href={perfil} tabIndex={-1} aria-hidden="true" className={cn('relative block shrink-0 rounded-full', foco)} data-testid="cartao-avatar-link">
            <Avatar className="h-[88px] w-[88px] border-0 ring-[3px] ring-background"><AvatarImage src={c.avatarUrl || ''} alt="" className="object-cover" /><AvatarFallback className="text-2xl">{c.nomeExibicao[0]?.toUpperCase()}</AvatarFallback></Avatar>
            {c.online && <span className="absolute bottom-[6px] right-[6px] h-4 w-4 rounded-full bg-green-500 ring-2 ring-background" data-testid="cartao-online-ponto" title="Online agora"><span className="sr-only">Online agora</span></span>}
          </Link>
          <Link href={perfil} className={cn('mt-[52px] block min-w-0 flex-1 rounded-md', foco)} data-testid="assinatura-link">
            <span className="flex items-center gap-1 font-bold"><span className="truncate">{c.nomeExibicao}</span>{c.verificado && <VerifiedIcon className="h-4 w-4 shrink-0 fill-current text-primary" role="img" aria-label="Verificado" />}</span>
            <span className="block truncate text-sm text-muted-foreground">@{c.username}</span>
          </Link>
        </div>
        {/* Ações: «Mensagem» agora; o espaço do 2.º botão («Enviar gorjeta») fica reservado para um PR próprio */}
        <div className="mt-3 flex items-center gap-2" data-testid="cartao-acoes">
          <Button type="button" variant="outline" size="sm" className="min-h-[44px] gap-1.5 rounded-full" onClick={() => { void mensagem(); }} disabled={conversa.isPending} aria-label={`Enviar mensagem a ${c.nomeExibicao}`} data-testid="cartao-mensagem"><MessageCircle className="h-4 w-4" aria-hidden="true" />Mensagem</Button>
          <span className="min-w-0 flex-1" data-slot="gorjeta" aria-hidden="true" />
        </div>
        <div className="mt-auto pt-3">
          <div className="flex min-h-[40px] flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-full border border-primary/60 px-4 py-1.5 text-[11px] font-bold uppercase leading-tight tracking-wide text-primary" data-testid="assinatura-pilula">
            <span data-testid="assinatura-estado">{esquerda}</span>
            {expirada
              ? <button type="button" onClick={onSubscrever} data-testid="assinatura-subscrever" aria-label={`Subscrever ${c.nomeExibicao}`} className={cn('-my-1 min-h-[36px] rounded-full px-2 font-bold uppercase underline-offset-2 hover:underline', foco)}>Subscrever</button>
              : direita && <span data-testid={i.estado === 'cancelada' ? 'assinatura-acesso' : 'assinatura-preco'}>{direita}</span>}
          </div>
          <p className="mt-1.5 min-h-[1rem] text-center text-xs text-muted-foreground" data-testid="assinatura-renova">{i.estado === 'ativa' && i.renovaEm ? `Renova a ${formatarData(i.renovaEm)}` : '\u00a0'}</p>
        </div>
      </div>
    </article>
  );
}

export function Assinaturas() {
  const queryClient = useQueryClient();
  const [filtro, setFiltro] = useState<Filtro>('todos');
  const [renovar, setRenovar] = useState<AssinaturaItem | null>(null);
  const chave = ['/api/me/assinaturas', filtro];
  const q = useInfiniteQuery({
    queryKey: chave,
    queryFn: ({ pageParam }) => getMinhasAssinaturas({ estado: filtro, ...(pageParam ? { cursor: String(pageParam) } : {}) }),
    initialPageParam: 0 as number,
    getNextPageParam: (u) => u.proximoCursor ?? undefined,
    retry: 1,
    refetchOnMount: 'always',
    placeholderData: keepPreviousData,   // ao mudar de filtro, as etiquetas e a lista não desaparecem enquanto carrega
  });
  const itens = q.data?.pages.flatMap((p) => p.itens) ?? [];
  const contagens = q.data?.pages[0]?.contagens;
  const total = contagens?.todos ?? 0;

  return (
    <div data-testid="colecoes-assinaturas" className="@container">
      {contagens && total > 0 && (
        <div role="group" aria-label="Filtrar assinaturas" className="mb-3 flex flex-wrap gap-2 px-4" data-testid="assinaturas-filtros">
          {(Object.keys(ROTULOS) as Filtro[]).map((f) => (
            <button key={f} type="button" aria-pressed={filtro === f} onClick={() => setFiltro(f)} data-testid={`filtro-${f}`}
              className={cn('inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                filtro === f ? 'bg-foreground text-background' : 'bg-secondary text-foreground hover:bg-secondary/70')}>
              {ROTULOS[f]} <span className="tabular-nums opacity-80">({contagens[f]})</span>
            </button>
          ))}
        </div>
      )}

      {q.isLoading && <p role="status" className="p-6 text-center text-sm text-muted-foreground" data-testid="colecoes-a-carregar"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden="true" />A carregar…</p>}
      {q.isError && (
        <div role="alert" className="m-4 rounded-xl border border-border p-4 text-center" data-testid="colecoes-erro">
          <p>Não foi possível carregar as tuas assinaturas.</p>
          <Button variant="outline" className="mt-3 min-h-[44px]" onClick={() => { void q.refetch(); }}>Tentar de novo</Button>
        </div>
      )}
      {q.isSuccess && total === 0 && (
        <div className="flex flex-col items-center gap-3 px-6 py-12 text-center" data-testid="assinaturas-vazio">
          <p className="text-base font-medium">Ainda não subscreveste nenhuma criadora</p>
          <Button asChild className="min-h-[44px]"><Link href="/explorar">Explorar</Link></Button>
        </div>
      )}
      {q.isSuccess && total > 0 && itens.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground" data-testid="assinaturas-filtro-vazio">Não há assinaturas neste filtro.</p>}

      <ul className="grid grid-cols-1 gap-3.5 px-4 @[34rem]:grid-cols-2" aria-label="Assinaturas" data-testid="assinaturas-lista">
        {itens.map((i) => (
          <li key={i.id} className="min-w-0 [&>*]:h-full" data-testid={i.disponivel ? `assinatura-${i.criadora!.username}` : `assinatura-indisponivel-${i.id}`}>
            {i.disponivel && i.criadora ? <CartaoAssinatura item={i} criadora={i.criadora} onSubscrever={() => setRenovar(i)} /> : (
              <div className="flex min-h-[88px] items-center gap-3 rounded-xl border border-border bg-card p-4 text-muted-foreground" data-testid="indisponivel">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-secondary"><Lock className="h-5 w-5" aria-hidden="true" /></span>
                <span><span className="block font-medium text-foreground">Indisponível</span><span className="block text-sm">{textoEstado(i)}</span></span>
              </div>
            )}
          </li>
        ))}
      </ul>

      {q.hasNextPage && (
        <div className="flex justify-center p-4"><Button variant="outline" className="min-h-[44px]" disabled={q.isFetchingNextPage} onClick={() => { void q.fetchNextPage(); }} data-testid="assinaturas-mais">{q.isFetchingNextPage ? 'A carregar…' : 'Carregar mais'}</Button></div>
      )}

      {renovar && renovar.criadora && (
        <SubscribeModal open onClose={() => setRenovar(null)} creatorUsername={renovar.criadora.username} creatorNome={renovar.criadora.nomeExibicao} creatorAvatar={renovar.criadora.avatarUrl}
          creatorVerificado={renovar.criadora.verificado} onSubscribed={() => { void queryClient.invalidateQueries({ queryKey: ['/api/me/assinaturas'] }); void queryClient.invalidateQueries({ queryKey: ['/api/subscriptions/me'] }); }} />
      )}
    </div>
  );
}
