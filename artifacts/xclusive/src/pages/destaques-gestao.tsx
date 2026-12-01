import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Check, ImageIcon, Loader2, Lock, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  getUserPosts, useCreateDestaque, useDeleteDestaque, useGetMeusDestaques, useReordenarDestaques, useSetDestaqueItens, useUpdateDestaque, getGetMeusDestaquesQueryKey,
  type DestaqueGestao, type Post,
} from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { DESTAQUES_LIMITES as L, contarTitulo, textoErroDestaques } from '@/lib/destaques';

/** Painel do Criador → «Destaques do perfil». Só a dona (a API responde 403 às restantes contas). */
export default function DestaquesGestaoPage() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const elegivel = !!user && user.tipoConta === 'criador';
  useEffect(() => { if (user && !elegivel) setLocation('/home'); }, [user, elegivel, setLocation]);
  if (!elegivel) return null;
  return <Gestao username={user!.username} />;
}

function Miniatura({ url, tipo, bloqueada }: { url?: string | null; tipo?: string | null; bloqueada?: boolean }) {
  const [falhou, setFalhou] = useState(false);
  return (
    <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary text-muted-foreground">
      {bloqueada || !url || falhou ? <ImageIcon className="h-5 w-5" aria-hidden="true" />
        : tipo === 'video' ? <video src={`${url}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" onError={() => setFalhou(true)} />
        : <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" onError={() => setFalhou(true)} />}
    </span>
  );
}

function Gestao({ username }: { username: string }) {
  const qc = useQueryClient();
  const chave = getGetMeusDestaquesQueryKey();
  const { data, isLoading, isError, error, refetch } = useGetMeusDestaques({ query: { queryKey: chave, retry: false } });
  const criar = useCreateDestaque(), atualizar = useUpdateDestaque(), ordenar = useReordenarDestaques(), apagar = useDeleteDestaque();
  const [titulo, setTitulo] = useState('');
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [editar, setEditar] = useState<DestaqueGestao | null>(null);
  const [apagarDe, setApagarDe] = useState<DestaqueGestao | null>(null);
  const lista = data?.destaques ?? [];
  const cheio = lista.length >= L.maxDestaques;
  const refrescar = () => Promise.all([qc.invalidateQueries({ queryKey: chave }), qc.invalidateQueries({ queryKey: ['/api/users', username, 'destaques'] })]);

  async function aoCriar(e: React.FormEvent) {
    e.preventDefault(); setErro(''); setAviso('');
    const n = contarTitulo(titulo);
    if (n < 1) { setErro('Escreve um título para o destaque.'); return; }
    if (n > L.tituloMax) { setErro(`O título pode ter no máximo ${L.tituloMax} caracteres.`); return; }
    try { const r = await criar.mutateAsync({ data: { titulo } }); setTitulo(''); await refrescar(); setAviso('Destaque criado. Junta-lhe publicações.'); setEditar(r.destaque); }
    catch (err) { setErro(textoErroDestaques(err, 'guardar')); }
  }
  async function mover(i: number, d: -1 | 1) {
    const ids = lista.map((x) => x.id); const j = i + d; if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]]; setErro(''); setAviso('');
    try { await ordenar.mutateAsync({ data: { ids } }); await refrescar(); setAviso('Ordem guardada.'); } catch (err) { setErro(textoErroDestaques(err, 'guardar')); }
  }
  async function alternar(x: DestaqueGestao, ativo: boolean) {
    setErro(''); setAviso('');
    try { await atualizar.mutateAsync({ id: x.id, data: { ativo } }); await refrescar(); } catch (err) { setErro(textoErroDestaques(err, 'guardar')); }
  }
  async function confirmarApagar() {
    if (!apagarDe) return; setErro(''); setAviso('');
    try { await apagar.mutateAsync({ id: apagarDe.id }); setApagarDe(null); await refrescar(); setAviso('Destaque apagado. As publicações continuam no teu perfil.'); } catch (err) { setApagarDe(null); setErro(textoErroDestaques(err, 'apagar')); }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6" data-testid="destaques-gestao">
      <Link href="/definicoes/monetizacao" className="mb-4 inline-flex min-h-[44px] items-center gap-2 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Painel do Criador</Link>
      <h1 className="text-2xl font-bold">Destaques do perfil</h1>
      <p className="mt-1 text-sm text-muted-foreground">Coleções com publicações que já tens. Quem vê cada publicação continua a ser decidido pelas regras dela: um destaque nunca dá acesso a mais do que a publicação original.</p>

      <form onSubmit={aoCriar} className="mt-6 flex flex-col gap-2 sm:flex-row sm:items-end" data-testid="destaque-form-novo">
        <div className="flex-1">
          <Label htmlFor="destaque-novo-titulo">Novo destaque</Label>
          <Input id="destaque-novo-titulo" value={titulo} onChange={(e) => setTitulo(e.target.value)} maxLength={L.tituloMax * 2} placeholder="Ex.: Viagens" autoComplete="off" disabled={cheio} aria-describedby="destaque-novo-ajuda" data-testid="destaque-novo-titulo" />
        </div>
        <Button type="submit" disabled={cheio || criar.isPending} className="min-h-[44px]" data-testid="destaque-criar">{criar.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}<span className="ml-2">Criar</span></Button>
      </form>
      <p id="destaque-novo-ajuda" className="mt-1 text-xs text-muted-foreground">{cheio ? `Já tens ${L.maxDestaques} destaques, que é o máximo. Apaga um para criar outro.` : `Título de 1 a ${L.tituloMax} caracteres. Podes ter até ${L.maxDestaques} destaques (${lista.length}/${L.maxDestaques}).`}</p>

      <div aria-live="polite" className="mt-3 min-h-[1.5rem]">
        {erro && <p role="alert" className="text-sm font-medium text-destructive" data-testid="destaques-erro">{erro}</p>}
        {!erro && aviso && <p className="flex items-center gap-1 text-sm font-medium text-muted-foreground" data-testid="destaques-aviso"><Check className="h-4 w-4" aria-hidden="true" />{aviso}</p>}
      </div>

      {isLoading && <p className="mt-6 text-sm text-muted-foreground" data-testid="destaques-a-carregar">A carregar…</p>}
      {isError && <div role="alert" className="mt-6 rounded-lg border border-border p-4"><p>{textoErroDestaques(error, 'carregar')}</p><Button variant="outline" className="mt-2" onClick={() => { void refetch(); }}>Tentar de novo</Button></div>}
      {data && lista.length === 0 && <p className="mt-6 rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground" data-testid="destaques-vazio">Ainda não tens destaques.</p>}

      <ul className="mt-4 flex flex-col gap-3" aria-label="Os teus destaques">
        {lista.map((x, i) => {
          const capa = x.itens.find((it) => it.postId === x.capaPostId) ?? x.itens[0];
          return (
            <li key={x.id} className="rounded-xl border border-border bg-card p-3" data-testid={`gestao-destaque-${x.id}`}>
              <div className="flex items-center gap-3">
                <Miniatura url={capa?.miniatura?.url} tipo={capa?.miniatura?.tipo} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{x.titulo}</p>
                  <p className="text-sm text-muted-foreground">{x.itens.length} {x.itens.length === 1 ? 'publicação' : 'publicações'}{x.ativo ? '' : ' · desativado'}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Switch checked={x.ativo} onCheckedChange={(v) => { void alternar(x, v); }} aria-label={`${x.ativo ? 'Desativar' : 'Ativar'} o destaque ${x.titulo}`} data-testid={`gestao-ativo-${x.id}`} />
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => setEditar(x)} data-testid={`gestao-editar-${x.id}`}><Pencil className="mr-1 h-4 w-4" aria-hidden="true" />Editar</Button>
                <Button variant="outline" size="icon" className="h-11 w-11" disabled={i === 0 || ordenar.isPending} onClick={() => { void mover(i, -1); }} aria-label={`Subir ${x.titulo}`} data-testid={`gestao-subir-${x.id}`}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
                <Button variant="outline" size="icon" className="h-11 w-11" disabled={i === lista.length - 1 || ordenar.isPending} onClick={() => { void mover(i, 1); }} aria-label={`Descer ${x.titulo}`} data-testid={`gestao-descer-${x.id}`}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
                <Button variant="outline" size="icon" className="ml-auto h-11 w-11 text-destructive" onClick={() => setApagarDe(x)} aria-label={`Apagar o destaque ${x.titulo}`} data-testid={`gestao-apagar-${x.id}`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
              </div>
            </li>
          );
        })}
      </ul>

      {editar && <EditorDestaque key={editar.id} destaque={lista.find((d) => d.id === editar.id) ?? editar} username={username} onFechar={() => setEditar(null)} onGuardado={async () => { await refrescar(); }} />}

      <AlertDialog open={!!apagarDe} onOpenChange={(o) => { if (!o) setApagarDe(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Apagar «{apagarDe?.titulo}»?</AlertDialogTitle><AlertDialogDescription>O destaque deixa de aparecer no teu perfil. As publicações não são apagadas.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction onClick={(e) => { e.preventDefault(); void confirmarApagar(); }} data-testid="gestao-confirmar-apagar">Apagar</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function EditorDestaque({ destaque, username, onFechar, onGuardado }: { destaque: DestaqueGestao; username: string; onFechar: () => void; onGuardado: () => Promise<void> }) {
  const atualizar = useUpdateDestaque(), definirItens = useSetDestaqueItens();
  const [titulo, setTitulo] = useState(destaque.titulo);
  const [ids, setIds] = useState<number[]>(destaque.itens.map((i) => i.postId));
  const [capa, setCapa] = useState<number | null>(destaque.capaPostId);
  const [erro, setErro] = useState('');
  const [aGuardar, setAGuardar] = useState(false);
  const jaTenho = useMemo(() => new Map(destaque.itens.map((i) => [i.postId, i])), [destaque.itens]);
  const meus = useInfiniteQuery({
    queryKey: [`/api/users/${username}/posts`, 'destaques-picker'],
    queryFn: ({ pageParam }) => getUserPosts(username, { page: pageParam, limit: 20 }),
    initialPageParam: 1, getNextPageParam: (u) => (u.hasMore ? u.page + 1 : undefined), retry: 1,
  });
  const posts = useMemo(() => { const v = new Set<number>(); return (meus.data?.pages ?? []).flatMap((p) => p.posts).filter((p) => (v.has(p.id) ? false : (v.add(p.id), true))); }, [meus.data]);
  const porId = useMemo(() => new Map(posts.map((p) => [p.id, p])), [posts]);
  const noMax = ids.length >= L.maxItens;

  function alternar(id: number) { setErro(''); setIds((a) => { if (a.includes(id)) { if (capa === id) setCapa(null); return a.filter((x) => x !== id); } if (a.length >= L.maxItens) { setErro(`Um destaque pode ter no máximo ${L.maxItens} publicações.`); return a; } return [...a, id]; }); }
  function mover(i: number, d: -1 | 1) { setIds((a) => { const j = i + d; if (j < 0 || j >= a.length) return a; const b = [...a]; [b[i], b[j]] = [b[j], b[i]]; return b; }); }

  async function guardar() {
    setErro('');
    const n = contarTitulo(titulo);
    if (n < 1) { setErro('Escreve um título para o destaque.'); return; }
    if (n > L.tituloMax) { setErro(`O título pode ter no máximo ${L.tituloMax} caracteres.`); return; }
    setAGuardar(true);
    try {
      await definirItens.mutateAsync({ id: destaque.id, data: { postIds: ids } });
      await atualizar.mutateAsync({ id: destaque.id, data: { titulo, capaPostId: capa !== null && ids.includes(capa) ? capa : null } });
      await onGuardado(); onFechar();
    } catch (err) { setErro(textoErroDestaques(err, 'guardar')); } finally { setAGuardar(false); }
  }

  const rotulo = (id: number) => { const p = porId.get(id); const i = jaTenho.get(id); return (p?.legenda ?? i?.legenda ?? '').trim() || `Publicação ${id}`; };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !aGuardar) onFechar(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" data-testid="destaque-editor">
        <DialogHeader><DialogTitle>Editar destaque</DialogTitle><DialogDescription>Escolhe o título, as publicações, a ordem e a capa.</DialogDescription></DialogHeader>
        <div>
          <Label htmlFor="destaque-titulo">Título</Label>
          <Input id="destaque-titulo" value={titulo} onChange={(e) => setTitulo(e.target.value)} autoComplete="off" data-testid="destaque-editor-titulo" />
          <p className="mt-1 text-xs text-muted-foreground">{contarTitulo(titulo)}/{L.tituloMax}</p>
        </div>

        <section aria-labelledby="destaque-itens-h">
          <h3 id="destaque-itens-h" className="text-sm font-semibold">No destaque ({ids.length}/{L.maxItens})</h3>
          {ids.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">Ainda sem publicações. Junta algumas abaixo.</p> : (
            <ol className="mt-2 flex flex-col gap-2" data-testid="destaque-editor-itens">
              {ids.map((id, i) => (
                <li key={id} className="flex items-center gap-2 rounded-lg border border-border p-2">
                  <Miniatura url={porId.get(id)?.media?.[0]?.url ?? jaTenho.get(id)?.miniatura?.url} tipo={porId.get(id)?.media?.[0]?.tipo ?? jaTenho.get(id)?.miniatura?.tipo} />
                  <span className="min-w-0 flex-1 truncate text-sm">{rotulo(id)}</span>
                  <Button type="button" variant={capa === id ? 'default' : 'outline'} size="sm" className="min-h-[44px]" aria-pressed={capa === id} onClick={() => setCapa(capa === id ? null : id)} data-testid={`editor-capa-${id}`}>{capa === id ? 'Capa' : 'Usar como capa'}</Button>
                  <Button type="button" variant="outline" size="icon" className="h-11 w-11" disabled={i === 0} onClick={() => mover(i, -1)} aria-label={`Subir a publicação ${rotulo(id)}`}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
                  <Button type="button" variant="outline" size="icon" className="h-11 w-11" disabled={i === ids.length - 1} onClick={() => mover(i, 1)} aria-label={`Descer a publicação ${rotulo(id)}`}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
                  <Button type="button" variant="outline" size="icon" className="h-11 w-11" onClick={() => alternar(id)} aria-label={`Tirar a publicação ${rotulo(id)} do destaque`} data-testid={`editor-tirar-${id}`}><X className="h-4 w-4" aria-hidden="true" /></Button>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section aria-labelledby="destaque-posts-h">
          <h3 id="destaque-posts-h" className="text-sm font-semibold">As tuas publicações</h3>
          {meus.isLoading && <p className="mt-1 text-sm text-muted-foreground">A carregar…</p>}
          {meus.isError && <p role="alert" className="mt-1 text-sm text-destructive">Não foi possível carregar as tuas publicações. <button type="button" className="underline" onClick={() => { void meus.refetch(); }}>Tentar de novo</button></p>}
          {!meus.isLoading && !meus.isError && posts.length === 0 && <p className="mt-1 text-sm text-muted-foreground">Ainda não tens publicações para juntar.</p>}
          <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4" data-testid="destaque-editor-posts">
            {posts.map((p: Post) => {
              const dentro = ids.includes(p.id); const m = p.media?.[0];
              return (
                <li key={p.id}>
                  <button type="button" onClick={() => alternar(p.id)} disabled={!dentro && noMax} aria-pressed={dentro} aria-label={`${dentro ? 'Tirar' : 'Juntar'} a publicação ${(p.legenda ?? '').trim() || p.id}${p.exclusivo ? ' (exclusiva)' : ''}`} data-testid={`editor-post-${p.id}`}
                    className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-md border border-border bg-secondary text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-pressed:ring-2 aria-pressed:ring-primary">
                    {m?.url ? (m.tipo === 'video' ? <video src={`${m.url}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" /> : <img src={m.url} alt="" loading="lazy" className="h-full w-full object-cover" />) : <span className="line-clamp-3 px-1">{(p.legenda ?? '').trim() || 'Texto'}</span>}
                    {p.exclusivo && <Lock className="absolute left-1 top-1 h-4 w-4 text-white drop-shadow" aria-hidden="true" />}
                    {dentro && <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground" aria-hidden="true"><Check className="h-3 w-3" /></span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {meus.hasNextPage && <Button type="button" variant="outline" className="mt-2 min-h-[44px]" disabled={meus.isFetchingNextPage} onClick={() => { void meus.fetchNextPage(); }}>{meus.isFetchingNextPage ? 'A carregar…' : 'Carregar mais'}</Button>}
        </section>

        <div aria-live="polite" className="min-h-[1.25rem]">{erro && <p role="alert" className="text-sm font-medium text-destructive" data-testid="destaque-editor-erro">{erro}</p>}</div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onFechar} disabled={aGuardar} className="min-h-[44px]">Cancelar</Button>
          <Button type="button" onClick={() => { void guardar(); }} disabled={aGuardar} className="min-h-[44px]" data-testid="destaque-editor-guardar">{aGuardar && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}Guardar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
