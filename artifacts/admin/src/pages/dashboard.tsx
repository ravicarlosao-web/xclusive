import { useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Users, Star, Activity, AlertCircle, ShieldAlert, CreditCard, Percent, Wallet } from 'lucide-react';
import { LineChart } from '@/components/charts/LineChart';
import { BarChart } from '@/components/charts/BarChart';
import { cn } from '@/lib/utils';
import { useLocation } from 'wouter';

import { MoneyIcon } from '@/components/icons/MoneyIcon';
export default function Dashboard() {
  const [, setLocation] = useLocation();

  const { data: kpis, isLoading: isLoadingKpis } = useQuery({
    queryKey: ['dashboard', 'kpis'],
    queryFn: adminApi.getDashboardKpis
  });

  const { data: charts, isLoading: isLoadingCharts } = useQuery({
    queryKey: ['dashboard', 'charts'],
    queryFn: adminApi.getDashboardCharts
  });

  const { data: feed, isLoading: isLoadingFeed } = useQuery({
    queryKey: ['dashboard', 'feed'],
    queryFn: adminApi.getActivityFeed,
    refetchInterval: 15000
  });

  // Reutiliza o mesmo query key que Settings usa — sem chamada duplicada
  const { data: commissionData, isLoading: isLoadingCommission } = useQuery({
    queryKey: ['commission-overview'],
    queryFn: adminApi.getCommissionOverview,
    staleTime: 60_000,
  });

  const totalComPersonalizada = (commissionData as any)?.criadores?.filter(
    (c: any) => c.comissaoPersonalizada !== null
  ).length ?? 0;

  const kpiCards = [
    { title: 'Total Utilizadores', value: kpis?.totalUtilizadores, icon: Users, color: 'text-blue-500', bg: 'bg-blue-500/10' },
    { title: 'Criadores Ativos', value: kpis?.totalCriadores, icon: Star, color: 'text-yellow-500', bg: 'bg-yellow-500/10' },
    { id: 'receita', title: 'Receita das compras (assinaturas e desbloqueios)', value: `${(kpis?.receitaTotal ?? 0).toLocaleString('pt-PT')} Kz`, icon: MoneyIcon, color: 'text-green-500', bg: 'bg-green-500/10', nota: 'Os carregamentos não são receita: ver «Carregamentos creditados».' },
    { id: 'comissao-mes', title: 'Comissão da plataforma este mês', value: `${(kpis?.comissaoMes ?? 0).toLocaleString('pt-PT')} Kz`, icon: Percent, color: 'text-violet-500', bg: 'bg-violet-500/10', nota: 'Retida nas compras deste mês.' },
    { id: 'carregado-mes', title: 'Carregado este mês (produção)', value: `${(kpis?.carregadoMes ?? 0).toLocaleString('pt-PT')} Kz`, icon: Wallet, color: 'text-emerald-500', bg: 'bg-emerald-500/10', nota: 'Carregamentos creditados, sem testes (sandbox).' },
    { id: 'carregado-total', title: 'Carregado no total (produção)', value: `${(kpis?.carregadoTotal ?? 0).toLocaleString('pt-PT')} Kz`, icon: Wallet, color: 'text-emerald-500', bg: 'bg-emerald-500/10' },
    { id: 'saldo-carteiras', title: 'Saldo total nas carteiras dos utilizadores', value: `${(kpis?.saldoTotalCarteiras ?? 0).toLocaleString('pt-PT')} Kz`, icon: Wallet, color: 'text-sky-500', bg: 'bg-sky-500/10', nota: `Ganhos das criadoras por levantar: ${(kpis?.ganhosPorLevantar ?? 0).toLocaleString('pt-PT')} Kz.` },
    ...(kpis?.taxasFornecedores != null ? [{ id: 'taxas-fornecedores', title: 'Taxas pagas aos fornecedores', value: `${kpis.taxasFornecedores.toLocaleString('pt-PT')} Kz`, icon: CreditCard, color: 'text-amber-500', bg: 'bg-amber-500/10', nota: 'Só as comissões que o fornecedor devolveu.' }] : []),
    { title: 'Posts Hoje', value: kpis?.postsHoje, icon: Activity, color: 'text-purple-500', bg: 'bg-purple-500/10' },
    { title: 'Novos Hoje', value: kpis?.novosHoje, icon: ShieldAlert, color: 'text-orange-500', bg: 'bg-orange-500/10' },
    { title: 'Denúncias', value: kpis?.denunciasPendentes, icon: AlertCircle, color: 'text-red-500', bg: 'bg-red-500/10', alert: (kpis?.denunciasPendentes || 0) > 5 },
    {
      title: 'Urgentes (menor)', value: kpis?.denunciasUrgentes, icon: ShieldAlert, color: 'text-red-500', bg: 'bg-red-500/10',
      alert: (kpis?.denunciasUrgentes || 0) > 0,
      sub: kpis?.urgenteMaisAntigaMin != null
        ? `Mais antiga há ${kpis.urgenteMaisAntigaMin < 60 ? `${kpis.urgenteMaisAntigaMin} min` : `${Math.floor(kpis.urgenteMaisAntigaMin / 60)} h`}`
        : undefined,
    },
    { id: 'levantamentos', title: 'Levantamentos', value: kpis?.levantamentosPendentes, icon: CreditCard, color: 'text-cyan-500', bg: 'bg-cyan-500/10', nota: 'Pedidos pendentes por tratar.' },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
        <p className="text-muted-foreground">Visão geral do sistema e métricas principais.</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {kpiCards.map((kpi, i) => (
          <Card key={i} className={cn("border-border", kpi.alert && "border-destructive/50")} data-testid={'id' in kpi && kpi.id ? `dash-${kpi.id}` : undefined}>
            <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
              <CardTitle className="text-sm font-medium text-muted-foreground">{kpi.title}</CardTitle>
              <div className={cn("p-2 rounded-md", kpi.bg)}>
                <kpi.icon className={cn("h-4 w-4", kpi.color)} />
              </div>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">
                {isLoadingKpis ? <div className="h-8 w-24 bg-muted animate-pulse rounded" /> : kpi.value}
              </div>
              {'sub' in kpi && kpi.sub ? <p className="mt-1 text-xs font-medium text-destructive">{kpi.sub}</p> : null}
              {'nota' in kpi && kpi.nota ? <p className="mt-1 text-xs text-muted-foreground">{kpi.nota}</p> : null}
            </CardContent>
          </Card>
        ))}

        {/* ── Card de Comissão — clicável, leva para Comissões ─────── */}
        <Card
          id="commission-summary-card"
          className="border-border cursor-pointer hover:border-primary/50 hover:bg-muted/30 transition-colors"
          onClick={() => setLocation('/commissions')}
          title="Ir para Comissões e Taxas"
        >
          <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
            <CardTitle className="text-sm font-medium text-muted-foreground">Comissão Global</CardTitle>
            <div className="p-2 rounded-md bg-violet-500/10">
              <Percent className="h-4 w-4 text-violet-500" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            {isLoadingCommission ? (
              <>
                <div className="h-8 w-16 bg-muted animate-pulse rounded" />
                <div className="h-3 w-28 bg-muted animate-pulse rounded mt-1" />
              </>
            ) : (
              <>
                <div className="text-2xl font-bold font-mono">
                  {(commissionData as any)?.taxaGlobal ?? '—'}%
                </div>
                <p className="text-xs text-muted-foreground">
                  {totalComPersonalizada > 0
                    ? `${totalComPersonalizada} criador${totalComPersonalizada > 1 ? 'es' : ''} com taxa personalizada`
                    : 'Todos os criadores na taxa global'}
                </p>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-7">
        <Card className="col-span-4 border-border">
          <CardHeader>
            <CardTitle>Crescimento (Users vs Creators)</CardTitle>
          </CardHeader>
          <CardContent className="pl-0">
            {isLoadingCharts ? (
              <div className="h-[300px] flex items-center justify-center text-muted-foreground">A carregar gráfico...</div>
            ) : (
              <BarChart
                data={charts?.dias30 || []}
                xAxisKey="data"
                bars={[
                  { dataKey: 'novosUtilizadores', color: 'hsl(var(--primary))', name: 'Novos Users' },
                  { dataKey: 'subscricoes', color: 'hsl(var(--primary)/0.3)', name: 'Subscrições' }
                ]}
              />
            )}
          </CardContent>
        </Card>

        <Card className="col-span-3 border-border">
          <CardHeader>
            <CardTitle>Receita Mensal (Kz)</CardTitle>
            <p className="text-xs text-muted-foreground">Compras dos últimos 30 dias, por dia e por tipo.</p>
          </CardHeader>
          <CardContent className="pl-0">
            {isLoadingCharts ? (
              <div className="h-[300px] flex items-center justify-center text-muted-foreground">A carregar gráfico...</div>
            ) : (
              <LineChart
                data={charts?.dias30 || []}
                xAxisKey="data"
                lines={[
                  { dataKey: 'subscricoes', color: 'hsl(var(--chart-1))', name: 'Subscrições' },
                  { dataKey: 'ppv', color: 'hsl(var(--chart-2))', name: 'Desbloqueios' },
                  { dataKey: 'gorjetas', color: 'hsl(var(--chart-4))', name: 'Gorjetas' },
                  { dataKey: 'bilhetes', color: 'hsl(var(--chart-5))', name: 'Bilhetes de live' },
                  { dataKey: 'prioritarias', color: 'hsl(var(--chart-3))', name: 'Mensagens prioritárias' }
                ]}
              />
            )}
            {/* PR 27: número e valor das mensagens prioritárias nos últimos 30 dias (a série `prioritarias` é o valor por dia; `prioritariasN`, o número) */}
            {!isLoadingCharts && (
              <p className="mt-2 px-4 text-xs text-muted-foreground" data-testid="dash-prioritarias-resumo">
                Mensagens prioritárias (30 dias): <strong className="text-foreground">{(charts?.dias30 ?? []).reduce((a: number, d: any) => a + Number(d.prioritariasN ?? 0), 0).toLocaleString('pt-PT')}</strong>
                {' '}no valor de <strong className="text-foreground">{(charts?.dias30 ?? []).reduce((a: number, d: any) => a + Number(d.prioritarias ?? 0), 0).toLocaleString('pt-PT')} Kz</strong>.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="border-border">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-primary" />
            Live Activity Feed
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {isLoadingFeed ? (
              Array.from({length: 5}).map((_, i) => (
                <div key={i} className="flex items-center gap-4">
                  <div className="h-2 w-2 rounded-full bg-muted animate-pulse" />
                  <div className="space-y-2 flex-1">
                    <div className="h-4 w-full bg-muted animate-pulse rounded" />
                  </div>
                </div>
              ))
            ) : (
              (feed as any[])?.map((item: any, i: number) => (
                <div key={i} className="flex items-start gap-4 text-sm group">
                  <div className="mt-1.5 h-2 w-2 rounded-full bg-primary ring-4 ring-primary/20 group-hover:ring-primary/40 transition-all" />
                  <div className="flex-1 space-y-1">
                    <p className="font-medium leading-none">{item.mensagem}</p>
                    <p className="text-xs text-muted-foreground font-mono">{item.criadoEm}</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
