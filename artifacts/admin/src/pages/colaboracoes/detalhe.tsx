import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'wouter';
import { ArrowLeft } from 'lucide-react';
import { format } from 'date-fns';
import { adminApi } from '@/lib/api';
import { etiquetaEstadoColab, etiquetaMotivoFim, etiquetaTipoCompra, etiquetaTipoNotificacao, etiquetaAcaoAuditoria, situacaoPost, kz } from '@/lib/etiquetas';

const data = (v?: string | null) => (v ? format(new Date(v), 'dd MMM yyyy, HH:mm') : '—');

/** PR 27 — Detalhe de uma colaboração (só leitura): a publicação, as duas contas, a percentagem, as datas, o motivo do fim, o dinheiro e o que foi enviado às criadoras. */
export default function ColaboracaoDetalhe() {
  const { id } = useParams<{ id: string }>();
  const { data: c, isLoading, isError, error } = useQuery({ queryKey: ['colaboracao', id], queryFn: () => adminApi.getColaboracao(Number(id)), retry: false });
  const voltar = <Link href="/colaboracoes" className="inline-flex min-h-9 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Todas as colaborações</Link>;
  if (isLoading) return <div className="space-y-4">{voltar}<p role="status">A carregar...</p></div>;
  if (isError || !c) return <div className="space-y-4">{voltar}<p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm" data-testid="colab-detalhe-erro">{(error as Error | null)?.message || 'Colaboração não encontrada.'}</p></div>;
  const p = c.post ? situacaoPost({ estado: c.post.estado, retiradoEm: c.post.retiradoEm, autorAtivo: true }) : null;
  const d = c.dinheiro;
  const celula = 'rounded-md border border-border bg-card p-4';
  return (
    <div className="space-y-6" data-testid="colab-detalhe" data-estado={c.estado}>
      {voltar}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Colaboração #{c.id}</h1>
        <span className="rounded border border-border bg-muted px-2 py-0.5 text-sm font-semibold" data-testid="colab-detalhe-estado">{etiquetaEstadoColab(c.estado)}</span>
      </div>

      {c.post?.retiradoEm ? (
        <div role="status" className="rounded-md border border-orange-500/40 bg-orange-500/10 p-4 text-sm" data-testid="colab-moderacao">
          <strong>Publicação retirada pela moderação</strong> em {data(c.post.retiradoEm)}{c.post.retiradoPor ? ` por @${c.post.retiradoPor}` : ''}.
          {c.post.retiradoMotivo ? <> Motivo: <span data-testid="colab-moderacao-motivo">{c.post.retiradoMotivo}</span></> : null}
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <section className={celula} aria-labelledby="c-contas">
          <h2 id="c-contas" className="mb-2 text-lg font-semibold">Contas</h2>
          <dl className="space-y-1 text-sm">
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Autora:</dt><dd data-testid="colab-autora"><Link href={`/users/${c.autora.id}`} className="text-primary hover:underline">@{c.autora.username}</Link></dd></div>
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Parceira:</dt><dd data-testid="colab-parceira"><Link href={`/users/${c.parceira.id}`} className="text-primary hover:underline">@{c.parceira.username}</Link></dd></div>
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Percentagem da parceira:</dt><dd data-testid="colab-percentagem" className="font-mono">{c.percentagem}%</dd></div>
          </dl>
        </section>

        <section className={celula} aria-labelledby="c-datas">
          <h2 id="c-datas" className="mb-2 text-lg font-semibold">Datas</h2>
          <dl className="space-y-1 text-sm">
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Convite:</dt><dd data-testid="colab-data-convite">{data(c.convidadoEm)}</dd></div>
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Expira:</dt><dd>{data(c.expiraEm)}</dd></div>
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Aceite:</dt><dd data-testid="colab-data-aceite">{data(c.aceiteEm)}</dd></div>
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Fim:</dt><dd data-testid="colab-data-fim">{data(c.terminadaEm ?? c.respondidoEm)}</dd></div>
            <div className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">Motivo do fim:</dt><dd data-testid="colab-motivo-fim">{c.motivoFim ? etiquetaMotivoFim(c.motivoFim) : '—'}</dd></div>
          </dl>
        </section>
      </div>

      <section className={celula} aria-labelledby="c-post">
        <h2 id="c-post" className="mb-2 text-lg font-semibold">Publicação</h2>
        {c.post ? (
          <div className="space-y-1 text-sm" data-testid="colab-post">
            <p className="break-words">{c.post.legenda || <span className="text-muted-foreground">Sem legenda</span>}</p>
            <p className="text-muted-foreground">#{c.post.id} · <span data-testid="colab-post-estado" className="font-medium text-foreground">{p?.etiqueta}</span> · {c.post.exclusivo ? (c.post.precoDesbloqueio ? `Venda única de ${kz(c.post.precoDesbloqueio)}` : 'Só para subscritores') : 'Gratuita'}{c.post.mais18 ? ' · +18' : ''}</p>
          </div>
        ) : <p className="text-sm text-muted-foreground" data-testid="colab-post-eliminado">A publicação já não existe.</p>}
      </section>

      <section className={celula} aria-labelledby="c-dinheiro" data-testid="colab-dinheiro">
        <h2 id="c-dinheiro" className="mb-2 text-lg font-semibold">Dinheiro</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-sm">
          <div><div className="text-muted-foreground">Vendas</div><div className="font-mono text-lg font-bold" data-testid="colab-vendas">{d.vendas.toLocaleString('pt-PT')}</div></div>
          <div><div className="text-muted-foreground">Pago pelos compradores</div><div className="font-mono text-lg font-bold" data-testid="colab-vendido">{kz(d.vendido)}</div></div>
          <div><div className="text-muted-foreground">Comissão da plataforma</div><div className="font-mono text-lg font-bold" data-testid="colab-comissao">{kz(d.comissao)}</div></div>
          <div><div className="text-muted-foreground">Ganho de @{c.autora.username}</div><div className="font-mono text-lg font-bold" data-testid="colab-ganho-autora">{kz(d.ganhoAutora)}</div></div>
          <div><div className="text-muted-foreground">Ganho de @{c.parceira.username}</div><div className="font-mono text-lg font-bold" data-testid="colab-ganho-parceira">{kz(d.ganhoParceira)}</div></div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Cada venda tem duas linhas (uma por criadora); o pago e a comissão contam-se uma só vez.</p>
        {c.vendas.length > 0 ? (
          <div className="mt-3 overflow-x-auto" role="region" aria-label="Vendas da colaboração" tabIndex={0}>
            <table className="w-full text-sm" data-testid="colab-vendas-tabela">
              <caption className="sr-only">Vendas da colaboração</caption>
              <thead><tr className="border-b border-border text-left text-xs uppercase text-muted-foreground"><th scope="col" className="px-2 py-2">Quando</th><th scope="col" className="px-2 py-2">Tipo</th><th scope="col" className="px-2 py-2">Comprador</th><th scope="col" className="px-2 py-2 text-right">Pago</th><th scope="col" className="px-2 py-2 text-right">Comissão</th><th scope="col" className="px-2 py-2 text-right">Autora</th><th scope="col" className="px-2 py-2 text-right">Parceira</th><th scope="col" className="px-2 py-2">Linhas</th></tr></thead>
              <tbody>
                {c.vendas.map((v: any) => (
                  <tr key={v.linhaAutora} className="border-b border-border last:border-0" data-testid="colab-venda">
                    <td className="px-2 py-2 whitespace-nowrap">{data(v.criadoEm)}</td><td className="px-2 py-2">{etiquetaTipoCompra(v.tipo)}</td><td className="px-2 py-2">{v.comprador ? `@${v.comprador}` : '—'}</td>
                    <td className="px-2 py-2 text-right font-mono">{kz(v.pago)}</td><td className="px-2 py-2 text-right font-mono">{kz(v.comissao)}</td><td className="px-2 py-2 text-right font-mono">{kz(v.liquidoAutora)}</td><td className="px-2 py-2 text-right font-mono">{kz(v.liquidoParceira)}</td>
                    <td className="px-2 py-2 font-mono text-xs text-muted-foreground">#{v.linhaAutora} + #{v.linhaParceira ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="mt-3 text-sm text-muted-foreground" data-testid="colab-sem-vendas">Ainda sem vendas.</p>}
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className={celula} aria-labelledby="c-notif">
          <h2 id="c-notif" className="mb-2 text-lg font-semibold">Avisos enviados</h2>
          {c.notificacoes.length > 0 ? (
            <ul className="space-y-2 text-sm" data-testid="colab-notificacoes">
              {c.notificacoes.map((n: any, i: number) => (
                <li key={i} data-tipo={n.tipo}><span className="font-medium" data-testid="colab-notif-tipo">{etiquetaTipoNotificacao(n.tipo)}</span>{n.destinatario ? <> para @{n.destinatario}</> : null} <span className="text-xs text-muted-foreground">· {data(n.criadoEm)}</span></li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Nenhum aviso.</p>}
        </section>
        <section className={celula} aria-labelledby="c-hist">
          <h2 id="c-hist" className="mb-2 text-lg font-semibold">Histórico</h2>
          {c.historico.length > 0 ? (
            <ul className="space-y-2 text-sm" data-testid="colab-historico">
              {c.historico.map((h: any, i: number) => (
                <li key={i}><span className="font-medium">{etiquetaAcaoAuditoria(h.acao) ?? h.acao}</span>{h.quem ? <> · @{h.quem}</> : null} <span className="text-xs text-muted-foreground">· {data(h.criadoEm)}</span></li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Sem registos.</p>}
        </section>
      </div>
    </div>
  );
}
