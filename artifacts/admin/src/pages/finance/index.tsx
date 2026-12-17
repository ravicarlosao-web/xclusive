import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { DataTable, Column } from '@/components/tables/DataTable';
import { Download, TrendingUp, ArrowUpRight, ArrowDownRight } from 'lucide-react';
import { format } from 'date-fns';
import { Link } from 'wouter';
import { Users } from 'lucide-react';
import { etiquetaTipoCompra, TIPOS_COMPRA, kz } from '@/lib/etiquetas';

import { MoneyIcon } from '@/components/icons/MoneyIcon';
export default function Finance() {
  const { data: kpis, isLoading: isLoadingKpis } = useQuery({
    queryKey: ['finance', 'kpis'],
    queryFn: adminApi.getFinanceKpis
  });

  // PR 27: filtro por tipo (inclui «Mensagem prioritária» e «Só colaborações»); 100 linhas por pedido para as duas linhas de uma venda em colaboração ficarem juntas
  const [filtroTipo, setFiltroTipo] = useState('');
  const { data: transactions, isLoading: isLoadingTx } = useQuery({
    queryKey: ['finance', 'transactions', filtroTipo],
    queryFn: () => adminApi.getTransactions({ limit: '100', ...(filtroTipo === 'colab' ? { colab: '1' } : filtroTipo ? { tipo: filtroTipo } : {}) })
  });

  const handleExport = async () => {
    try {
      const blob = await adminApi.exportTransactions();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `transactions-${format(new Date(), 'yyyy-MM-dd')}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      console.error(e);
    }
  };

  const columns: Column<any>[] = [
    { header: 'ID', accessorKey: 'id', className: 'font-mono text-xs text-muted-foreground' },
    { 
      header: 'Tipo', 
      cell: (item) => (
        <div className="flex items-center gap-2">
          {item.tipo === 'subscricao' ? (
            <ArrowDownRight className="h-4 w-4 shrink-0 text-green-500" />
          ) : (
            <ArrowUpRight className="h-4 w-4 shrink-0 text-orange-500" />
          )}
          <span data-testid={`tx-tipo-${item.id}`}>{etiquetaTipoCompra(item.tipo)}</span>
          {item.colabId ? (
            <span className="inline-flex items-center gap-1 rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary" data-testid={`tx-colab-${item.id}`}>
              <Users className="h-3 w-3" aria-hidden="true" />Colab
            </span>
          ) : null}
        </div>
      )
    },
    { 
      header: 'Valor', 
      cell: (item) => (
        <span className={`font-bold font-mono ${item.tipo === 'subscricao' ? 'text-green-500' : ''}`}>
          {item.tipo === 'subscricao' ? '+' : ''}{item.valor?.toLocaleString()} Kz
        </span>
      )
    },
    { header: 'Colaboração', cell: (item) => item.colabId ? (
      <div className="text-xs leading-tight" data-testid={`tx-colab-info-${item.id}`}>
        <Link href={`/colaboracoes/${item.colabId}`} className="text-primary hover:underline">Colaboração #{item.colabId}</Link>
        <div className="text-muted-foreground">{item.colabParceira ? 'Parte da parceira' : 'Parte da autora'} · liga à linha <span className="font-mono" data-testid={`tx-ligada-${item.id}`}>#{item.linhaLigadaId ?? '—'}</span></div>
        <div className="text-muted-foreground">Pago pelo comprador: <span className="font-mono">{kz(item.valorPago)}</span> (comissão {kz(item.comissaoVenda)})</div>
      </div>
    ) : <span className="text-muted-foreground">—</span> },
    { header: 'Pagador → Criador', cell: (item) => (
      <div className="leading-tight">
        <div className="text-primary" data-testid={`tx-pagador-${item.id}`}>{item.pagadorUsername ? `@${item.pagadorUsername}` : '—'}</div>
        <div className="text-xs text-muted-foreground" data-testid={`tx-recetor-${item.id}`}>→ {item.recetorUsername ? `@${item.recetorUsername}` : '—'}</div>
      </div>
    ) },
    { 
      header: 'Data', 
      cell: (item) => <span className="text-muted-foreground">{format(new Date(item.criadoEm), 'dd MMM yyyy, HH:mm')}</span>
    },
    { 
      header: 'Estado', 
      cell: () => <span className="text-muted-foreground">Concluído</span>
    }
  ];

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Financeiro</h1>
          <p className="text-muted-foreground">Visão global das transações e receitas da plataforma.</p>
        </div>
        <Button onClick={handleExport} variant="outline" className="bg-card">
          <Download className="mr-2 h-4 w-4" /> Exportar CSV
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Receita das compras (assinaturas e desbloqueios)</CardTitle>
            <TrendingUp className="h-4 w-4 shrink-0 text-blue-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-mono" data-testid="fin-receita-compras">
              {isLoadingKpis ? '...' : `${(kpis?.receitaTotal ?? 0).toLocaleString('pt-PT')} Kz`}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Todas as compras na plataforma, antes da comissão.</p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Receita das compras deste mês</CardTitle>
            <TrendingUp className="h-4 w-4 shrink-0 text-blue-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-mono" data-testid="fin-receita-mes">
              {isLoadingKpis ? '...' : `${(kpis?.receitaMes ?? 0).toLocaleString('pt-PT')} Kz`}
            </div>
          </CardContent>
        </Card>

        <Card className="border-primary/50 bg-primary/5">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-primary">Receita da Plataforma (Taxas)</CardTitle>
            <MoneyIcon className="h-4 w-4 shrink-0 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-mono text-primary" data-testid="fin-comissao">
              {isLoadingKpis ? '...' : `${(kpis?.comissaoRetida ?? 0).toLocaleString('pt-PT')} Kz`}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Comissão retida sobre as compras.</p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Payouts Concluídos</CardTitle>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-green-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-mono" data-testid="fin-payouts-concluidos">
              {isLoadingKpis ? '...' : `${(kpis?.payouts?.concluidos ?? 0).toLocaleString('pt-PT')} Kz`}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Levantamentos já pagos às criadoras.</p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Payouts Pendentes</CardTitle>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-orange-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-mono text-orange-500" data-testid="fin-payouts-pendentes">
              {isLoadingKpis ? '...' : `${(kpis?.payouts?.pendentes ?? 0).toLocaleString('pt-PT')} Kz`}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Levantamentos pedidos, aprovados ou retidos, por pagar.</p>
          </CardContent>
        </Card>
      </div>
      {/* PR 27: os três totais, cada coisa contada UMA vez (uma venda em colaboração são duas linhas, mas um só pagamento do comprador) */}
      <section aria-labelledby="totais-titulo" data-testid="fin-totais" className="space-y-3">
        <h2 id="totais-titulo" className="text-xl font-bold">Totais das compras</h2>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Card className="border-border"><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Volume bruto</CardTitle></CardHeader>
            <CardContent><div className="text-xl font-bold font-mono" data-testid="fin-volume-bruto">{isLoadingKpis ? '...' : kz(kpis?.volumeBruto)}</div><p className="mt-1 text-xs text-muted-foreground">O que os compradores pagaram, uma só vez.</p></CardContent></Card>
          <Card className="border-border"><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Comissão da plataforma</CardTitle></CardHeader>
            <CardContent><div className="text-xl font-bold font-mono" data-testid="fin-comissao-total">{isLoadingKpis ? '...' : kz(kpis?.comissaoRetida)}</div><p className="mt-1 text-xs text-muted-foreground">Contada uma só vez em cada compra.</p></CardContent></Card>
          <Card className="border-border"><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Ganhos das criadoras</CardTitle></CardHeader>
            <CardContent><div className="text-xl font-bold font-mono" data-testid="fin-ganhos-criadoras">{isLoadingKpis ? '...' : kz(kpis?.ganhosCriadoras)}</div><p className="mt-1 text-xs text-muted-foreground">Volume bruto menos a comissão; cada criadora fica com a sua parte.</p></CardContent></Card>
          <Card className="border-border"><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Pagamentos e ticket médio</CardTitle></CardHeader>
            <CardContent><div className="text-xl font-bold font-mono" data-testid="fin-pagamentos">{isLoadingKpis ? '...' : `${(kpis?.pagamentos ?? 0).toLocaleString('pt-PT')} · ${kz(kpis?.ticketMedio)}`}</div><p className="mt-1 text-xs text-muted-foreground">Uma venda em colaboração conta como um pagamento.</p></CardContent></Card>
        </div>
        <div className="overflow-x-auto rounded-md border border-border bg-card" role="region" aria-label="Compras por tipo" tabIndex={0}>
          <table className="w-full text-sm" data-testid="fin-por-tipo">
            <caption className="sr-only">Compras por tipo</caption>
            <thead><tr className="border-b border-border text-left text-xs uppercase text-muted-foreground"><th scope="col" className="px-3 py-2">Tipo</th><th scope="col" className="px-3 py-2 text-right">Pagamentos</th><th scope="col" className="px-3 py-2 text-right">Volume</th><th scope="col" className="px-3 py-2 text-right">Comissão</th></tr></thead>
            <tbody>
              {(kpis?.porTipo ?? []).map((t: any) => (
                <tr key={t.tipo} className="border-b border-border last:border-0" data-testid={`fin-tipo-${t.tipo}`}>
                  <th scope="row" className="px-3 py-2 text-left font-medium">{etiquetaTipoCompra(t.tipo)}</th>
                  <td className="px-3 py-2 text-right font-mono">{Number(t.pagamentos).toLocaleString('pt-PT')}</td>
                  <td className="px-3 py-2 text-right font-mono">{kz(t.valor)}</td>
                  <td className="px-3 py-2 text-right font-mono">{kz(t.comissao)}</td>
                </tr>
              ))}
              {(kpis?.porTipo ?? []).length === 0 && !isLoadingKpis ? <tr><td colSpan={4} className="px-3 py-4 text-center text-muted-foreground" data-testid="fin-por-tipo-vazio">Ainda não há compras.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <p className="text-sm text-muted-foreground" data-testid="fin-colab-resumo">
          Colaborações: <strong className="text-foreground">{(kpis?.colab?.vendas ?? 0).toLocaleString('pt-PT')}</strong> {(kpis?.colab?.vendas ?? 0) === 1 ? 'venda' : 'vendas'}, {kz(kpis?.colab?.valor)} pagos pelos compradores (comissão {kz(kpis?.colab?.comissao)}); as autoras ficam com {kz(kpis?.colab?.ganhoAutoras)} e as parceiras com {kz(kpis?.colab?.ganhoParceiras)}.
          {' '}<Link href="/colaboracoes" className="text-primary hover:underline">Ver colaborações</Link>
        </p>
      </section>
      <p className="-mt-2 text-sm text-muted-foreground" data-testid="fin-nota-receita">Os carregamentos não são receita: ver «Carregamentos creditados».</p>

      {/* Carregamentos creditados (todos os canais, contados uma só vez): o dinheiro que entrou nas carteiras */}
      <section aria-labelledby="carregamentos-titulo" data-testid="finance-carregamentos">
        <h2 id="carregamentos-titulo" className="text-xl font-bold mb-4">Carregamentos creditados <span className="text-sm font-normal text-muted-foreground">(produção)</span></h2>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
          {([['Total', kpis?.carregamentos?.totalCreditado, 'total'], ['Transferência manual', kpis?.carregamentos?.porCanal?.manual, 'manual'], ['AppyPay', kpis?.carregamentos?.porCanal?.appypay, 'appypay'],
            ['kursiPay', kpis?.carregamentos?.porCanal?.kursipay, 'kursipay'], ['Sellorapay', kpis?.carregamentos?.porCanal?.sellorapay, 'sellorapay']] as [string, number | undefined, string][]).map(([nome, v, id]) => (
            <Card key={id} className="border-border">
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">{nome}</CardTitle></CardHeader>
              <CardContent><div className="text-xl font-bold font-mono" data-testid={`carreg-${id}`}>{isLoadingKpis ? '...' : `${(v ?? 0).toLocaleString('pt-PT')} Kz`}</div></CardContent>
            </Card>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Só carregamentos já creditados em produção; este mês: <span data-testid="carreg-mes">{(kpis?.carregamentos?.creditadoMes ?? 0).toLocaleString('pt-PT')} Kz</span>.</p>
        {kpis?.carregamentos?.taxasFornecedores ? (
          <p className="mt-1 text-xs text-muted-foreground" data-testid="carreg-taxas">Taxas pagas aos fornecedores (só as devolvidas por eles): <span className="font-mono">{kpis.carregamentos.taxasFornecedores.total.toLocaleString('pt-PT')} Kz</span> em {kpis.carregamentos.taxasFornecedores.n} carregamento{kpis.carregamentos.taxasFornecedores.n > 1 ? 's' : ''}.</p>
        ) : null}
        {kpis?.carregamentos?.sandbox?.n > 0 ? (
          <p className="mt-1 text-xs text-muted-foreground" data-testid="carreg-sandbox">Testes (sandbox), fora do total: <span className="font-mono">{kpis.carregamentos.sandbox.total.toLocaleString('pt-PT')} Kz</span> em {kpis.carregamentos.sandbox.n} carregamento{kpis.carregamentos.sandbox.n > 1 ? 's' : ''}.</p>
        ) : null}
      </section>

      <div className="pt-4">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold">Registo de Transações</h2>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            Tipo
            <select value={filtroTipo} onChange={(e) => setFiltroTipo(e.target.value)} data-testid="fin-filtro-tipo" aria-label="Filtrar as transações por tipo"
              className="h-10 rounded-md border border-border bg-card px-3 text-sm text-foreground">
              <option value="">Todos os tipos</option>
              {Object.entries(TIPOS_COMPRA).map(([v, e]) => <option key={v} value={v}>{e}</option>)}
              <option value="colab">Só colaborações</option>
            </select>
          </label>
        </div>
        <DataTable 
          columns={columns} 
          data={(transactions as any)?.data ?? transactions ?? []} 
          isLoading={isLoadingTx}
        />
      </div>
    </div>
  );
}
