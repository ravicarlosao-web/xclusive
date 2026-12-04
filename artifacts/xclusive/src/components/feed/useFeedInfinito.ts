import { useCallback, useMemo } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { getFeed, type PaginatedFeed, type Post } from '@workspace/api-client-react';
import type { FiltroFeed } from './FeedTabs';

/** Publicações por página do Início (o servidor aceita até 20). */
export const POSTS_POR_PAGINA = 12;
/**
 * Teto de publicações carregadas numa lista: passado isto deixa de carregar sozinho (a memória não cresce sem limite) e a pessoa
 * é convidada a atualizar ou a ir ao Explorar. 200 publicações ≈ 17 páginas, bem mais do que se vê numa sessão normal.
 */
export const LIMITE_POSTS = 200;

/**
 * Feed do Início por cursor (`nextCursor` do servidor): estável mesmo que cheguem publicações novas (sem repetidas nem saltos).
 * A chave começa por '/api/feed' como antes: as invalidações do PostCard, do compositor e de «seguir» continuam a refazer esta lista.
 * `staleTime` de 1 min: ao voltar de um perfil a lista já carregada aparece logo (sem refazer todas as páginas) e o scroll mantém-se.
 */
export function useFeedInfinito(filtro: FiltroFeed) {
  const queryClient = useQueryClient();
  const chave = useMemo(() => ['/api/feed', filtro, 'cursor'] as const, [filtro]);
  const q = useInfiniteQuery<PaginatedFeed, Error, InfiniteData<PaginatedFeed, string | null>, readonly unknown[], string | null>({
    queryKey: chave,
    queryFn: ({ pageParam, signal }) => getFeed({ filtro, limit: POSTS_POR_PAGINA, ...(pageParam ? { cursor: pageParam } : {}) }, { signal }),
    initialPageParam: null,
    getNextPageParam: (ultima) => (ultima.hasMore && ultima.nextCursor ? ultima.nextCursor : undefined),
    staleTime: 60_000,
  });

  // Junta as páginas e descarta repetidos por id (no separador «Em alta» os pontos mudam entre páginas e uma publicação pode voltar a aparecer).
  const posts = useMemo<Post[]>(() => {
    const vistos = new Set<number>(); const lista: Post[] = [];
    for (const pg of q.data?.pages ?? []) for (const p of pg.posts) if (!vistos.has(p.id)) { vistos.add(p.id); lista.push(p); }
    return lista;
  }, [q.data]);

  const noLimite = posts.length >= LIMITE_POSTS;
  /** «Atualizar»: volta à 1.ª página (as seguintes deitam-se fora) em vez de refazer a lista toda. */
  const atualizar = useCallback(() => {
    queryClient.setQueryData<InfiniteData<PaginatedFeed, string | null>>(chave, (d) => (d ? { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) } : d));
    return q.refetch();
  }, [queryClient, chave, q]);

  return {
    posts, noLimite,
    aCarregar: q.isLoading, erro: q.error, erroInicial: q.isError && posts.length === 0, aAtualizar: q.isFetching && !q.isFetchingNextPage,
    haMais: !!q.hasNextPage && !noLimite, aCarregarMais: q.isFetchingNextPage, erroMais: q.isFetchNextPageError,
    carregarMais: () => { void q.fetchNextPage(); }, atualizar, refazer: () => { void q.refetch(); },
  };
}
