import { useState } from 'react';
import { Link } from 'wouter';
import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Lock } from 'lucide-react';
import { getMinhasAssinaturas, type AssinaturaItem } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { VerifiedIcon } from '@/components/shared/VerifiedIcon';
import { SubscribeModal } from '@/components/wallet/SubscribeModal';
import { formatarData } from '@/lib/subscricoes';
import { cn } from '@/lib/utils';

type Filtro = 'todos' | 'ativas' | 'expiradas';
const ROTULOS: Record<Filtro, string> = { todos: 'Todos', ativas: 'Ativas', expiradas: 'Expiradas' };

/** Texto do estado, conforme os estados reais do servidor (ativa, cancelada com acesso até uma data, expirada). */
export function textoEstado(i: Pick<AssinaturaItem, 'estado' | 'renovaEm' | 'acessoAte'>): string {
  if (i.estado === 'ativa') return i.renovaEm ? `Ativa, renova a ${formatarData(i.renovaEm)}` : 'Ativa';
  if (i.estado === 'cancelada') return i.acessoAte ? `Cancelada, acesso até ${formatarData(i.acessoAte)}` : 'Cancelada';
  return 'Expirada';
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
    <section aria-labelledby="col-ass-h" data-testid="colecoes-assinaturas">
      <h2 id="col-ass-h" className="sr-only">Assinaturas</h2>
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

      <ul className="flex flex-col" aria-label="Assinaturas" data-testid="assinaturas-lista">
        {itens.map((i) => (
          <li key={i.id} className="flex items-center gap-3 border-b border-border px-4 py-3" data-testid={i.disponivel ? `assinatura-${i.criadora!.username}` : `assinatura-indisponivel-${i.id}`}>
            {i.disponivel && i.criadora ? (
              <>
                <Link href={`/perfil/${i.criadora.username}`} className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="assinatura-link">
                  <Avatar className="h-12 w-12 shrink-0 border border-border"><AvatarImage src={i.criadora.avatarUrl || ''} alt="" /><AvatarFallback>{i.criadora.nomeExibicao[0]?.toUpperCase()}</AvatarFallback></Avatar>
                  <span className="min-w-0">
                    <span className="flex items-center gap-1 font-bold"><span className="truncate">{i.criadora.nomeExibicao}</span>{i.criadora.verificado && <VerifiedIcon className="h-4 w-4 shrink-0 fill-current text-primary" role="img" aria-label="Verificado" />}</span>
                    <span className="block truncate text-sm text-muted-foreground">@{i.criadora.username}</span>
                    <span className="block text-sm text-muted-foreground" data-testid="assinatura-estado">{textoEstado(i)}</span>
                  </span>
                </Link>
                <div className="flex shrink-0 items-center gap-2">
                  {i.estado === 'expirada' ? (
                    <Button size="sm" className="min-h-[44px]" onClick={() => setRenovar(i)} data-testid="assinatura-subscrever" aria-label={`Subscrever ${i.criadora.nomeExibicao}`}>Subscrever</Button>
                  ) : (
                    <Button asChild size="sm" variant="outline" className="min-h-[44px]"><Link href="/definicoes?aba=subscricoes" data-testid="assinatura-gerir" aria-label={`Gerir a assinatura de ${i.criadora.nomeExibicao}`}>Gerir</Link></Button>
                  )}
                </div>
              </>
            ) : (
              <div className="flex min-h-[44px] items-center gap-3 text-muted-foreground" data-testid="indisponivel">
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
    </section>
  );
}
