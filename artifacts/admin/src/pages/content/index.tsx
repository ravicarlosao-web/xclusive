import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { Search, Trash2, Heart, MessageCircle, Play, Image as ImageIcon } from 'lucide-react';
import { format } from 'date-fns';
import { AcoesMais18, SeloMais18 } from '@/components/mais18/AcoesMais18';
import { situacaoPost, ESTADOS_POST } from '@/lib/etiquetas';
import { Link } from 'wouter';

export default function Content() {
  const [searchTerm, setSearchTerm] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('');   // PR 27: estado da publicação (posts.estado) ou «retirado» (moderação)
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: posts, isLoading } = useQuery({
    queryKey: ['posts', filtroEstado],
    queryFn: () => adminApi.getPosts(filtroEstado ? { estado: filtroEstado } : undefined)
  });

  const deletePost = useMutation({
    mutationFn: ({ id, motivo }: { id: number, motivo: string }) => adminApi.deletePost(id, motivo),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      toast({ title: 'Publicação eliminada' });
    },
    // O servidor explica porquê (ex.: 409 conteúdo retirado ou denúncia de menor por decidir). A resposta de erro vem em JSON.
    onError: (e: Error) => {
      let mensagem = 'Não foi possível eliminar a publicação.';
      try { mensagem = JSON.parse(e.message)?.error ?? mensagem; } catch { /* mensagem não é JSON */ }
      toast({ variant: 'destructive', title: 'Publicação não eliminada', description: mensagem });
    },
  });

  const handleDelete = (id: number) => {
    if (!window.confirm('Tens a certeza que queres apagar este post? Esta acção é irreversível e remove também a media associada.')) {
      return;
    }
    const motivo = (prompt('Motivo da eliminação (obrigatório, mínimo 10 caracteres; fica registado):') ?? '').trim();
    if (!motivo) return;
    if (motivo.length < 10) {
      toast({ variant: 'destructive', title: 'Motivo demasiado curto', description: 'Indica um motivo com pelo menos 10 caracteres.' });
      return;
    }
    deletePost.mutate({ id, motivo });
  };

  const postList: any[] = posts?.data ?? posts ?? [];
  const filteredPosts = postList.filter((p: any) => 
    p.legenda?.toLowerCase().includes(searchTerm.toLowerCase()) || 
    p.autorUsername?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Conteúdo</h1>
          <p className="text-muted-foreground">Monitorização do feed global de publicações.</p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            Estado
            <select value={filtroEstado} onChange={(e) => setFiltroEstado(e.target.value)} data-testid="conteudo-filtro-estado" aria-label="Filtrar as publicações por estado"
              className="h-10 min-w-0 flex-1 rounded-md border border-border bg-card px-3 text-sm text-foreground">
              <option value="">Todos os estados</option>
              {Object.entries(ESTADOS_POST).map(([v, e]) => <option key={v} value={v}>{e}</option>)}
            </select>
          </label>
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Pesquisar conteúdo ou criador..."
              className="pl-9 bg-card border-border"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>
      </div>

      {isLoading ? (
        <div>A carregar publicações...</div>
      ) : filteredPosts.length === 0 ? (
        <p className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground" data-testid="conteudo-vazio">Nenhuma publicação com estes filtros.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {filteredPosts.map((post: any) => (
            <Card key={post.id} className="border-border bg-card overflow-hidden flex flex-col" data-testid="conteudo-post" data-post-id={post.id} data-estado={situacaoPost(post).chave}>
              <div className="relative aspect-square bg-muted flex items-center justify-center">
                {post.tipo === 'video' && !post.exclusivo ? (
                  <div className="absolute inset-0 bg-black/20 flex items-center justify-center">
                    <Play className="h-12 w-12 text-white opacity-70" />
                  </div>
                ) : (
                  <ImageIcon className="h-12 w-12 text-muted-foreground/30" />
                )}
                {/* Capa dos posts públicos (o ícone fica por baixo como fallback; em erro a capa esconde-se) */}
                {post.capaUrl && (post.capaTipo === 'video' ? (
                  <video src={`${post.capaUrl}#t=0.1`} muted playsInline preload="metadata" data-testid="capa-video"
                    className="absolute inset-0 w-full h-full object-cover"
                    onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                ) : (
                  <img src={post.capaUrl} alt="" loading="lazy" data-testid="capa-img"
                    className="absolute inset-0 w-full h-full object-cover"
                    onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                ))}
                {post.exclusivo && (
                  <span data-testid="selo-exclusivo" className="absolute top-2 right-2 rounded-md bg-primary px-1.5 py-0.5 text-[10px] font-bold uppercase text-primary-foreground">
                    Exclusivo
                  </span>
                )}
                {post.mais18 && <SeloMais18 className="absolute top-2 left-2" />}
                {/* Fallback mock image placeholder text */}
                <div className="absolute bottom-2 right-2 bg-black/60 text-white text-[10px] px-2 py-1 rounded uppercase tracking-wider font-bold">
                  {post.tipo}
                </div>
              </div>
              <CardContent className="p-4 flex-1">
                <div className="flex justify-between items-start mb-2">
                  <span className="min-w-0 break-words font-medium text-primary text-sm">@{post.autorUsername}</span>
                  <span className="text-xs text-muted-foreground">{format(new Date(post.criadoEm), 'dd MMM')}</span>
                </div>
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  <span data-testid="post-estado" className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${post.visivel ? 'border-green-500/30 bg-green-500/10 text-green-400' : 'border-orange-500/30 bg-orange-500/10 text-orange-400'}`}>{situacaoPost(post).etiqueta}</span>
                  {post.colabId ? <Link href={`/colaboracoes/${post.colabId}`} data-testid="post-colab" className="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary hover:underline">Colab #{post.colabId}</Link> : null}
                </div>
                <p className="text-sm line-clamp-3 text-foreground/90">{post.legenda}</p>
                <div className="mt-3 border-t border-border pt-3">
                  <AcoesMais18 tipo="post" id={post.id} donoId={post.autorId} mais18={!!post.mais18} />
                </div>
              </CardContent>
              <CardFooter className="p-3 bg-muted/20 border-t border-border flex justify-between items-center">
                <div className="flex gap-3 text-muted-foreground text-xs font-mono">
                  <span className="flex items-center gap-1"><Heart className="h-3 w-3" /> {post.totalCurtidas}</span>
                  <span className="flex items-center gap-1"><MessageCircle className="h-3 w-3" /> --</span>
                </div>
                <Button 
                  variant="ghost" 
                  size="icon" 
                  className="h-7 w-7 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  aria-label="Eliminar publicação"
                  onClick={() => handleDelete(post.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
