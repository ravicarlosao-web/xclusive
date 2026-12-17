import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Search } from 'lucide-react';
import { format } from 'date-fns';
import { adminApi } from '@/lib/api';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ESTADOS_COLAB, etiquetaEstadoColab, etiquetaEstadoPost, kz } from '@/lib/etiquetas';

const POR_PAGINA = 20;

/** PR 27 — Colaborações (só leitura): lista com filtro por estado e pesquisa por @utilizadora. Funciona com o interruptor global desligado (lê o que existe; vazio decente). */
export default function Colaboracoes() {
  const [estado, setEstado] = useState('');
  const [texto, setTexto] = useState('');
  const [q, setQ] = useState('');
  const [pagina, setPagina] = useState(1);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['colaboracoes', estado, q, pagina],
    queryFn: () => adminApi.getColaboracoes({ page: String(pagina), limit: String(POR_PAGINA), ...(estado ? { estado } : {}), ...(q ? { q } : {}) }),
  });
  const itens: any[] = data?.data ?? [];
  const total: number = data?.total ?? data?.pagination?.total ?? itens.length;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const porEstado: Record<string, number> = data?.porEstado ?? {};
  const semNada = !isLoading && !isError && itens.length === 0;
  const comFiltros = !!estado || !!q;

  return (
    <div className="space-y-6" data-testid="colab-admin">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Colaborações</h1>
        <p className="text-muted-foreground">Publicações feitas em conjunto por duas criadoras. Só leitura.</p>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Colaborações por estado" data-testid="colab-resumo-estados">
        {Object.entries(ESTADOS_COLAB).map(([v, e]) => (
          <button key={v} type="button" onClick={() => { setEstado(estado === v ? '' : v); setPagina(1); }} aria-pressed={estado === v} data-testid={`colab-estado-${v}`}
            className={`min-h-9 rounded-full border px-3 text-sm ${estado === v ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card text-muted-foreground hover:text-foreground'}`}>
            {e} <span className="font-mono">{(porEstado[v] ?? 0).toLocaleString('pt-PT')}</span>
          </button>
        ))}
      </div>

      <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={(e) => { e.preventDefault(); setQ(texto.trim()); setPagina(1); }} role="search">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Estado
          <select value={estado} onChange={(e) => { setEstado(e.target.value); setPagina(1); }} data-testid="colab-filtro-estado" aria-label="Filtrar as colaborações por estado"
            className="h-10 min-w-0 flex-1 rounded-md border border-border bg-card px-3 text-sm text-foreground">
            <option value="">Todos os estados</option>
            {Object.entries(ESTADOS_COLAB).map(([v, e]) => <option key={v} value={v}>{e}</option>)}
          </select>
        </label>
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Pesquisar por @utilizadora" aria-label="Pesquisar colaborações por utilizadora" data-testid="colab-pesquisa" className="h-10 pl-9 bg-card border-border" />
        </div>
        <Button type="submit" variant="outline" className="h-10" data-testid="colab-pesquisar">Pesquisar</Button>
        {comFiltros ? <Button type="button" variant="ghost" className="h-10" data-testid="colab-limpar" onClick={() => { setEstado(''); setTexto(''); setQ(''); setPagina(1); }}>Limpar filtros</Button> : null}
      </form>

      {isLoading ? <p role="status">A carregar colaborações...</p> : null}
      {isError ? (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm" data-testid="colab-erro">
          Não foi possível carregar as colaborações. <Button variant="link" className="h-auto p-0" onClick={() => { void refetch(); }}>Tentar novamente</Button>
        </div>
      ) : null}
      {semNada ? (
        <div className="rounded-md border border-border bg-card p-8 text-center" data-testid="colab-vazio">
          <p className="font-medium">{comFiltros ? 'Nenhuma colaboração com estes filtros.' : 'Ainda não há colaborações.'}</p>
          <p className="mt-1 text-sm text-muted-foreground">{comFiltros ? 'Tira um filtro ou muda a pesquisa.' : 'Quando as criadoras começarem a convidar-se, aparecem aqui.'}</p>
        </div>
      ) : null}

      {itens.length > 0 ? (
        <div className="grid gap-3" data-testid="colab-lista">
          {itens.map((c) => (
            <Link key={c.id} href={`/colaboracoes/${c.id}`} data-testid="colab-linha" data-colab-id={c.id} data-estado={c.estado}
              className="block rounded-md border border-border bg-card p-4 transition-colors hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Card className="border-0 bg-transparent shadow-none">
                <CardContent className="p-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">#{c.id}</span>
                    <span className="rounded border border-border bg-muted px-2 py-0.5 text-xs font-semibold" data-testid="colab-linha-estado">{etiquetaEstadoColab(c.estado)}</span>
                    {c.post?.retiradoEm ? <span className="rounded border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-xs font-semibold text-orange-400" data-testid="colab-linha-retirada">Retirada pela moderação</span> : null}
                  </div>
                  <p className="mt-2 min-w-0 break-words text-sm font-medium"><span className="text-primary">@{c.autora.username}</span> com <span className="text-primary">@{c.parceira.username}</span> <span className="font-normal text-muted-foreground">({c.percentagem}% para a parceira)</span></p>
                  <p className="mt-1 line-clamp-2 break-words text-sm text-muted-foreground">{c.post?.legenda || (c.post ? `Publicação ${etiquetaEstadoPost(c.post.estado).toLowerCase()}` : 'Publicação já não existe')}</p>
                  <p className="mt-2 text-xs text-muted-foreground">Convite {format(new Date(c.convidadoEm), 'dd MMM yyyy')} · {c.dinheiro.vendas.toLocaleString('pt-PT')} {c.dinheiro.vendas === 1 ? 'venda' : 'vendas'} · {kz(c.dinheiro.vendido)} pagos pelos compradores</p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      ) : null}

      {paginas > 1 ? (
        <div className="flex items-center justify-between" data-testid="colab-paginas">
          <Button variant="outline" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)}>Anterior</Button>
          <span className="text-sm text-muted-foreground">Página {pagina} de {paginas}</span>
          <Button variant="outline" disabled={pagina >= paginas} onClick={() => setPagina(pagina + 1)}>Seguinte</Button>
        </div>
      ) : null}
    </div>
  );
}
