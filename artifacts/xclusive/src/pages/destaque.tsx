import { Link, useLocation, useParams } from 'wouter';
import { ArrowLeft, Lock } from 'lucide-react';
import { useGetDestaque } from '@workspace/api-client-react';
import { PostCard } from '@/components/shared/PostCard';
import { PostSkeleton } from '@/components/shared/SkeletonLoaders';
import { Button } from '@/components/ui/button';

/** Coleção de um destaque: os posts já existentes da criadora, com o MESMO acesso do post original (a API decide o que cada pessoa recebe). */
export default function DestaquePage() {
  const { username = '', id = '' } = useParams<{ username: string; id: string }>();
  const [, setLocation] = useLocation();
  const n = Number(id);
  const { data, isLoading, isError, error, refetch } = useGetDestaque(username, n, { query: { queryKey: ['/api/users', username, 'destaques', n], enabled: Number.isInteger(n) && n > 0, retry: false } });
  const status = (error as { status?: number } | null)?.status;
  const voltar = () => { if (window.history.length > 1) window.history.back(); else setLocation(`/perfil/${username}`); };
  const mensagem = status === 403 ? 'Esta conta é privada.' : status === 404 || !(n > 0) ? 'Este destaque não existe ou já não está disponível.' : 'Não foi possível carregar o destaque. Tenta novamente.';

  return (
    <div className="mx-auto w-full max-w-[640px] min-h-[100dvh] sm:border-x sm:border-border" data-testid="destaque-pagina">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-background/95 px-3 py-2 backdrop-blur">
        <button type="button" onClick={voltar} aria-label="Voltar ao perfil" data-testid="destaque-voltar"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="h-5 w-5" aria-hidden="true" /></button>
        <div className="min-w-0">
          <h1 className="truncate text-lg font-bold" data-testid="destaque-titulo">{data?.titulo ?? 'Destaque'}</h1>
          <p className="truncate text-sm text-muted-foreground">@{username}{data ? ` · ${data.total} ${data.total === 1 ? 'publicação' : 'publicações'}` : ''}</p>
        </div>
      </header>
      {isLoading && <PostSkeleton />}
      {isError && (
        <div role="alert" className="flex flex-col items-center gap-3 p-8 text-center" data-testid="destaque-erro">
          <p>{mensagem}</p>
          <div className="flex gap-2">
            {status !== 404 && status !== 403 && <Button variant="outline" onClick={() => { void refetch(); }}>Tentar de novo</Button>}
            <Button asChild variant="outline"><Link href={`/perfil/${username}`}>Ir para o perfil</Link></Button>
          </div>
        </div>
      )}
      {data && data.ativo === false && <p className="border-b border-border bg-secondary px-4 py-2 text-sm text-muted-foreground" data-testid="destaque-inativo">Este destaque está desativado: só tu o vês.</p>}
      {data && data.posts.length === 0 && <p className="p-8 text-center text-muted-foreground" data-testid="destaque-vazio"><Lock className="mx-auto mb-2 h-6 w-6" aria-hidden="true" />Não há publicações para mostrar.</p>}
      {data && data.posts.map((post) => <PostCard key={post.id} post={post} variante="feed" />)}
    </div>
  );
}
