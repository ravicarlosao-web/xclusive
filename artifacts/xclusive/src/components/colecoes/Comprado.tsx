import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ImageIcon, Loader2, Lock, Play } from 'lucide-react';
import { getMeuComprado, getPost, type CompradoItem, type Post } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { VerifiedIcon } from '@/components/shared/VerifiedIcon';
import { PostDetailModal } from '@/components/shared/PostDetailModal';
import { formatarData, kz } from '@/lib/subscricoes';
import { Link } from 'wouter';

function Miniatura({ item }: { item: CompradoItem }) {
  const [falhou, setFalhou] = useState(false);
  const m = item.post?.miniatura;
  return (
    <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary text-muted-foreground" data-testid="comprado-miniatura">
      {!m || falhou ? <ImageIcon className="h-5 w-5" aria-hidden="true" />
        : m.tipo === 'video' ? <span className="relative flex h-full w-full items-center justify-center"><video src={`${m.url}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" onError={() => setFalhou(true)} /><Play className="absolute h-4 w-4 text-white drop-shadow" aria-hidden="true" /></span>
        : <img src={m.url} alt="" loading="lazy" className="h-full w-full object-cover" onError={() => setFalhou(true)} />}
    </span>
  );
}

export function Comprado() {
  const q = useInfiniteQuery({
    queryKey: ['/api/me/comprado'],
    queryFn: ({ pageParam }) => getMeuComprado(pageParam ? { cursor: String(pageParam) } : undefined),
    initialPageParam: 0 as number,
    getNextPageParam: (u) => u.proximoCursor ?? undefined,
    retry: 1,
    refetchOnMount: 'always',
  });
  const itens = q.data?.pages.flatMap((p) => p.itens) ?? [];
  const [aAbrir, setAAbrir] = useState<number | null>(null);
  const [post, setPost] = useState<Post | null>(null);
  const [erroAbrir, setErroAbrir] = useState('');

  async function abrir(id: number) {
    setErroAbrir(''); setAAbrir(id);
    try { setPost(await getPost(id)); } catch { setErroAbrir('Não foi possível abrir este conteúdo. Tenta novamente.'); } finally { setAAbrir(null); }
  }

  return (
    <section aria-labelledby="col-comp-h" data-testid="colecoes-comprado">
      <h2 id="col-comp-h" className="sr-only">Comprado</h2>
      {q.isLoading && <p role="status" className="p-6 text-center text-sm text-muted-foreground" data-testid="colecoes-a-carregar"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden="true" />A carregar…</p>}
      {q.isError && (
        <div role="alert" className="m-4 rounded-xl border border-border p-4 text-center" data-testid="colecoes-erro">
          <p>Não foi possível carregar o que compraste.</p>
          <Button variant="outline" className="mt-3 min-h-[44px]" onClick={() => { void q.refetch(); }}>Tentar de novo</Button>
        </div>
      )}
      {q.isSuccess && itens.length === 0 && <div className="px-6 py-12 text-center" data-testid="comprado-vazio"><p className="text-base font-medium">Ainda não compraste nenhum conteúdo</p></div>}
      <div aria-live="polite" className="px-4">{erroAbrir && <p role="alert" className="py-2 text-sm font-medium text-destructive" data-testid="comprado-erro-abrir">{erroAbrir}</p>}</div>

      <ul className="flex flex-col" aria-label="Conteúdos comprados" data-testid="comprado-lista">
        {itens.map((i) => (
          <li key={i.id} className="border-b border-border" data-testid={i.disponivel ? `comprado-${i.id}` : `comprado-indisponivel-${i.id}`}>
            {i.disponivel && i.criadora && i.post ? (
              <button type="button" onClick={() => { void abrir(i.post!.id); }} disabled={aAbrir === i.post.id} aria-label={`Abrir o conteúdo comprado a ${i.criadora.nomeExibicao}, ${formatarData(i.compradoEm)}`} data-testid="comprado-abrir"
                className="flex min-h-[44px] w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <Miniatura item={i} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 font-bold">
                    <Avatar className="h-5 w-5 shrink-0"><AvatarImage src={i.criadora.avatarUrl || ''} alt="" /><AvatarFallback className="text-[10px]">{i.criadora.nomeExibicao[0]?.toUpperCase()}</AvatarFallback></Avatar>
                    <span className="truncate">{i.criadora.nomeExibicao}</span>{i.criadora.verificado && <VerifiedIcon className="h-4 w-4 shrink-0 fill-current text-primary" role="img" aria-label="Verificado" />}
                  </span>
                  <span className="block truncate text-sm text-muted-foreground">@{i.criadora.username}{i.post.legenda ? ` · ${i.post.legenda}` : ''}</span>
                  <span className="block text-sm text-muted-foreground" data-testid="comprado-data">Comprado em {formatarData(i.compradoEm)} · <span className="font-medium text-foreground">{kz(i.valor)}</span></span>
                </span>
              </button>
            ) : (
              <div className="flex min-h-[44px] items-center gap-3 px-4 py-3 text-muted-foreground" data-testid="indisponivel">
                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-secondary"><Lock className="h-5 w-5" aria-hidden="true" /></span>
                <span><span className="block font-medium text-foreground">Indisponível</span><span className="block text-sm">Comprado em {formatarData(i.compradoEm)} · {kz(i.valor)}</span></span>
              </div>
            )}
          </li>
        ))}
      </ul>
      {q.hasNextPage && <div className="flex justify-center p-4"><Button variant="outline" className="min-h-[44px]" disabled={q.isFetchingNextPage} onClick={() => { void q.fetchNextPage(); }} data-testid="comprado-mais">{q.isFetchingNextPage ? 'A carregar…' : 'Carregar mais'}</Button></div>}
      <PostDetailModal post={post} onClose={() => setPost(null)} />
    </section>
  );
}
