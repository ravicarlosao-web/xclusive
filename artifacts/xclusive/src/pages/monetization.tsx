import { useAuth, DadosBancarios, WithdrawalItem } from '@/contexts/AuthContext';
import { Link, useLocation } from 'wouter';
import { useEffect, useState } from 'react';
import { PlanDialog } from '@/components/monetization/PlanDialog';
import { TipoSubscricaoCard, type TipoSubscricao } from '@/components/subscricoes/TipoSubscricaoCard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Users, Eye, Activity, Plus, TrendingUp, Building2, CheckCircle2, AlertCircle, ArrowDownToLine, Loader2, Radio, ChevronRight } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer } from 'recharts';
import { cn } from '@/lib/utils';
import {
  useGetCreatorStats,
  useGetSubscriptionPlans,
  useGetCreatorEarnings,
  getGetCreatorStatsQueryKey,
  getGetSubscriptionPlansQueryKey,
  getGetCreatorEarningsQueryKey,
  type SubscriptionPlan,
  getFreshAuthToken,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { FaixaVerificacaoEmAnalise } from '@/components/shared/FaixaVerificacaoEmAnalise';
import { AvisoVerificarEmail } from '@/components/settings/AvisoVerificarEmail';

import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { ColabAtalho } from '@/components/colab/ColabAtalho';
import { VendasRecentes } from '@/components/monetization/VendasRecentes';
import { GRUPO_KZ } from '@/lib/formatarKz';
type Period = '7d' | '30d' | '1y';

function formatKz(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M Kz`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(0)}K Kz`;
  return `${value} Kz`;
}

const ANGOLAN_BANKS = [
  'BAI - Banco Angolano de Investimentos',
  'BFA - Banco de Fomento Angola',
  'BPC - Banco de Poupança e Crédito',
  'BIC - Banco BIC',
  'Millennium Atlântico',
  'SOL - Banco Sol',
  'Keve - Banco Keve',
  'BNI - Banco de Negócios Internacional',
  'Outro',
];

export default function Monetization() {
  const { user, ganhos, saveDadosBancarios, getPayoutAccount, requestWithdrawal, listWithdrawals, getWithdrawalInfo } = useAuth();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const [period, setPeriod] = useState<Period>('30d');

  // Bank details
  const [editingBank, setEditingBank] = useState(false);
  const [bankForm, setBankForm] = useState<DadosBancarios>({ iban: '', nomeTitular: '', banco: '' });
  const [bankSaved, setBankSaved] = useState(false);
  const [bankError, setBankError] = useState('');
  const [bankSaving, setBankSaving] = useState(false);
  // Dados de pagamento e histórico vêm do servidor (não do localStorage)
  const [dadosBancarios, setDadosBancarios] = useState<DadosBancarios | null>(null);
  const [withdrawals, setWithdrawals] = useState<WithdrawalItem[]>([]);
  const [withdrawalInfo, setWithdrawalInfo] = useState<{ minimo: number; ganhos: number } | null>(null);

  // Plan dialogs
  const [editPlan, setEditPlan] = useState<SubscriptionPlan | null>(null);
  const [newPlanOpen, setNewPlanOpen] = useState(false);
  // Tipo de subscrição da criadora (servidor). Com 'gratuita' os planos não se aplicam a novas subscrições.
  const [tipoSub, setTipoSub] = useState<TipoSubscricao | null>(null);

  // Withdrawal
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawalError, setWithdrawalError] = useState('');
  const [withdrawalSuccess, setWithdrawalSuccess] = useState<number | null>(null);
  const [withdrawalValue, setWithdrawalValue] = useState('');

  // Live stream state
  const [activeStreamId, setActiveStreamId] = useState<number | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);


  // ── API queries ───────────────────────────────────────────────────────────
  const { data: stats, isLoading: statsLoading } = useGetCreatorStats({
    query: { queryKey: getGetCreatorStatsQueryKey(), enabled: !!user && user.tipoConta === 'criador' },
  });
  // Taxa de comissão efetiva da criadora (GET /creator/stats): null/ausente = não definida.
  const taxaComissao = (stats as { taxaComissao?: number | null } | undefined)?.taxaComissao;

  const { data: plans, isLoading: plansLoading } = useGetSubscriptionPlans({
    query: { queryKey: getGetSubscriptionPlansQueryKey(), enabled: !!user && user.tipoConta === 'criador' },
  });

  const { data: earningsRaw, isLoading: earningsLoading } = useGetCreatorEarnings(
    { period },
    { query: { queryKey: getGetCreatorEarningsQueryKey({ period }), enabled: !!user && user.tipoConta === 'criador' } },
  );

  // Format chart data
  const chartData = (earningsRaw ?? []).map((p) => ({
    date: new Date(p.data).toLocaleDateString('pt-PT', { day: 'numeric', month: 'short' }),
    ganhos: p.valor,
  }));

  // ── Effects ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (user && user.tipoConta !== 'criador') setLocation('/home');
  }, [user, setLocation]);

  async function reloadPayout() {
    try {
      const [acc, list, info] = await Promise.all([getPayoutAccount(), listWithdrawals(), getWithdrawalInfo()]);
      setDadosBancarios(acc);
      if (acc) setBankForm(acc);
      setWithdrawals(list);
      setWithdrawalInfo(info); // mínimo e ganhos vêm do servidor
    } catch { /* sem dados: o formulário fica vazio */ }
  }

  useEffect(() => {
    if (!user || user.tipoConta !== 'criador') return;
    void reloadPayout();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Verificar live activa ao montar
  useEffect(() => {
    if (!user || user.tipoConta !== 'criador') return;
    (async () => {
      try {
        const token = await getFreshAuthToken();
        const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
        const res = await fetch(`${base}/api/live/active`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return;
        const streams: Array<{ id: number; criadorId: number }> = await res.json();
        const mine = streams.find((s) => s.criadorId === user.id);
        setActiveStreamId(mine?.id ?? null);
      } catch { /* ignorar */ }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  if (!user || user.tipoConta !== 'criador') return null;

  // ── Handlers ──────────────────────────────────────────────────────────────
  async function handleSaveBank() {
    setBankError('');
    if (!bankForm.iban.trim() || !bankForm.nomeTitular.trim() || !bankForm.banco.trim()) {
      setBankError('Preenche todos os campos.');
      return;
    }
    setBankSaving(true);
    try {
      await saveDadosBancarios(bankForm); // o servidor valida o IBAN angolano
      await reloadPayout();
      setBankSaved(true);
      setEditingBank(false);
      setTimeout(() => setBankSaved(false), 3000);
    } catch (e: any) {
      setBankError(e.message || 'Erro ao guardar os dados bancários.');
    } finally {
      setBankSaving(false);
    }
  }

  async function handleWithdrawal() {
    setWithdrawing(true);
    setWithdrawalError('');
    setWithdrawalSuccess(null);
    try {
      const typed = Number(withdrawalValue.replace(',', '.'));
      const amount = await requestWithdrawal(withdrawalValue.trim() && Number.isFinite(typed) ? typed : undefined);
      setWithdrawalSuccess(amount);
      setWithdrawalValue('');
      await reloadPayout(); // histórico com o novo pedido pendente
    } catch (e: any) {
      setWithdrawalError(e.message || 'Erro ao solicitar levantamento.');
    } finally {
      setWithdrawing(false);
    }
  }

  function handlePlanSaved() {
    queryClient.invalidateQueries({ queryKey: ['/api/creator/plans'] });
    queryClient.invalidateQueries({ queryKey: ['/api/creator/stats'] });
  }

  async function handleEndLive() {
    if (!activeStreamId) return;
    setLiveLoading(true);
    try {
      const token = await getFreshAuthToken();
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      const res = await fetch(`${base}/api/live/${activeStreamId}/end`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(err.error || 'Erro ao terminar live');
      }
      setActiveStreamId(null);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Erro ao terminar live';
      alert(msg);
    } finally {
      setLiveLoading(false);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="w-full max-w-6xl mx-auto p-4 sm:p-8 pb-24">
      <AvisoVerificarEmail />
      <FaixaVerificacaoEmAnalise />
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">Painel do Criador</h1>
          <p className="text-muted-foreground mt-1 text-sm sm:text-base">Gere os teus ganhos, subscritores e conteúdo exclusivo.</p>
        </div>
        {/* Percentagem que a criadora recebe = 100 − taxa efetiva (base de dados). Sem taxa definida, não se mostra. */}
        {typeof taxaComissao === 'number' && (
          <div className="bg-primary/10 border border-primary/20 text-primary px-4 py-2 rounded-xl font-bold flex items-center gap-2" data-testid="taxa-criadora">
            <TrendingUp className="w-5 h-5" /> Fica com {(100 - taxaComissao).toLocaleString('pt-PT', { maximumFractionDigits: 2 })}% do teu ganho em Kz
          </div>
        )}
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <Card className="bg-card border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Ganhos este Mês</CardTitle>
            <span className="text-xs font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full">Kz</span>
          </CardHeader>
          <CardContent>
            {statsLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            ) : (
              <>
                <div className="text-2xl font-bold">
                  {(stats?.ganhosMes ?? 0).toLocaleString('pt-PT', GRUPO_KZ)} Kz
                </div>
                <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                  <Activity className="w-3 h-3" /> Ganhos no mês atual
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card className="bg-card border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Subscritores Ativos</CardTitle>
            <Users className="w-4 h-4 text-blue-600 dark:text-blue-500" />
          </CardHeader>
          <CardContent>
            {statsLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            ) : (
              <>
                <div className="text-2xl font-bold">{stats?.totalSubscritores ?? 0}</div>
                <p className="text-xs text-green-700 dark:text-green-500 mt-1 flex items-center gap-1">
                  <Activity className="w-3 h-3" /> +{stats?.novosSubscritores ?? 0} novos este mês
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card className="bg-card border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Retenção</CardTitle>
            <Activity className="w-4 h-4 text-yellow-700 dark:text-yellow-500" />
          </CardHeader>
          <CardContent>
            {statsLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            ) : (
              <>
                <div className="text-2xl font-bold">{stats?.taxaRetencao ?? 0}%</div>
                <p className="text-xs text-muted-foreground mt-1">Taxa de renovação</p>
              </>
            )}
          </CardContent>
        </Card>

        <Card className="bg-card border-border">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Conteúdo Publicado</CardTitle>
            <Eye className="w-4 h-4 text-purple-600 dark:text-purple-500" />
          </CardHeader>
          <CardContent>
            {statsLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            ) : (
              <>
                <div className="text-2xl font-bold">{stats?.visualizacoesTotais ?? 0}</div>
                <p className="text-xs text-muted-foreground mt-1">
                  Total ganho: {(stats?.ganhosTotal ?? 0).toLocaleString('pt-PT', GRUPO_KZ)} Kz
                </p>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Live Stream Panel */}
      <Card className="mb-8 bg-gradient-to-r from-red-100/70 dark:from-red-950/40 to-zinc-100/70 dark:to-zinc-900/60 border-red-500/30">
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-full flex items-center justify-center ${activeStreamId ? 'bg-red-600' : 'bg-zinc-700'}`}>
              <Radio className={`w-5 h-5 text-white ${activeStreamId ? 'animate-pulse' : ''}`} />
            </div>
            <div>
              <CardTitle className="text-base">Transmissão ao Vivo</CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                {activeStreamId ? `Live activa — ID #${activeStreamId}` : 'Sem live activa no momento'}
              </p>
            </div>
          </div>
          {activeStreamId && (
            <span className="inline-flex items-center gap-1 bg-red-600 text-white text-xs font-bold px-3 py-1 rounded-full animate-pulse">
              <span className="w-1.5 h-1.5 bg-white rounded-full" />
              AO VIVO
            </span>
          )}
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          {activeStreamId ? (
            <>
              <Button
                onClick={() => setLocation('/ir-em-direto')}
                className="gap-2 bg-red-600 hover:bg-red-700 border-0 text-white font-semibold"
              >
                <Radio className="w-4 h-4 animate-pulse" />
                Ir para o Estúdio de Transmissão
              </Button>
              <Button
                onClick={handleEndLive}
                disabled={liveLoading}
                variant="outline"
                className="gap-2 border-red-500/50 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50"
              >
                {liveLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Terminar Live
              </Button>
            </>
          ) : (
            <Button
              onClick={() => setLocation('/ir-em-direto')}
              className="gap-2 bg-gradient-to-r from-red-600 to-pink-600 hover:from-red-700 hover:to-pink-700 border-0 text-white font-semibold"
            >
              <Radio className="w-4 h-4" />
              Ir em Direto
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Tipo de subscrição (gratuita | paga) */}
      <div className="mb-8">
        <TipoSubscricaoCard onTipo={setTipoSub} />
      </div>

      {/* Mensagem automática de boas-vindas (só criadoras verificadas) */}
      {user?.verificado === true && (
        <Link href="/definicoes/monetizacao/boas-vindas" data-testid="link-boas-vindas"
          className="mb-8 flex min-h-[44px] items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="min-w-0">
            <span className="block font-semibold">Mensagem de boas-vindas</span>
            <span className="block text-sm text-muted-foreground">Envia uma mensagem automática a quem começa a seguir-te.</span>
          </span>
          <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Link>
      )}

      {/* Destaques do perfil (coleções de posts já publicados) */}
      {user?.tipoConta === 'criador' && (
        <Link href="/definicoes/monetizacao/destaques" data-testid="link-destaques"
          className="mb-8 flex min-h-[44px] items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="min-w-0">
            <span className="block font-semibold">Destaques do perfil</span>
            <span className="block text-sm text-muted-foreground">Junta publicações tuas em coleções que aparecem no teu perfil.</span>
          </span>
          <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Link>
      )}

      <ColabAtalho />

      {/* Chart + Plans */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mb-8">
        <Card className="lg:col-span-2 bg-card border-border">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Ganhos ao longo do tempo (Kz)</CardTitle>
            <div className="flex gap-2">
              {(['7d', '30d', '1y'] as Period[]).map((p) => (
                <Button
                  key={p}
                  variant={period === p ? 'default' : 'outline'}
                  size="sm"
                  className={cn('h-8', period === p && 'bg-secondary text-foreground')}
                  onClick={() => setPeriod(p)}
                >
                  {p === '7d' ? '7D' : p === '30d' ? '30D' : 'Anual'}
                </Button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <div className="h-[300px] w-full">
              {earningsLoading ? (
                <div className="flex items-center justify-center h-full">
                  <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
                </div>
              ) : chartData.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
                  <TrendingUp className="w-10 h-10 mb-2 opacity-30" />
                  <p className="text-sm">Nenhuma transação neste período</p>
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                    <XAxis dataKey="date" stroke="hsl(var(--chart-axis))" fontSize={12} tickLine={false} axisLine={false} />
                    <YAxis stroke="hsl(var(--chart-axis))" fontSize={12} tickLine={false} axisLine={false} tickFormatter={formatKz} width={70} />
                    <RechartsTooltip
                      contentStyle={{ backgroundColor: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: '8px' }}
                      itemStyle={{ color: 'hsl(var(--chart-line))', fontWeight: 'bold' }}
                      formatter={(v: number) => [`${Number(v).toLocaleString('pt-PT', GRUPO_KZ)} Kz`, 'Ganhos']}
                    />
                    <Line type="monotone" dataKey="ganhos" stroke="hsl(var(--chart-line))" strokeWidth={3} dot={{ r: 4, fill: 'hsl(var(--card))', strokeWidth: 2 }} activeDot={{ r: 6, fill: 'hsl(var(--chart-line))' }} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Plans Management (só para subscrição paga) */}
        {tipoSub !== 'gratuita' && (
        <Card className="bg-card border-border flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Os Meus Planos</CardTitle>
            <Button size="icon" variant="ghost" className="h-8 w-8 text-primary hover:bg-primary/10 rounded-full" onClick={() => setNewPlanOpen(true)}>
              <Plus className="w-5 h-5" />
            </Button>
          </CardHeader>
          <CardContent className="flex-1 flex flex-col gap-4">
            {plansLoading ? (
              <div className="flex items-center justify-center flex-1 py-8">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
              </div>
            ) : plans && plans.length > 0 ? (
              <>
                {plans.map((plan) => (
                  <div key={plan.id} className={cn(
                    'border rounded-xl p-4 relative overflow-hidden',
                    plan.ativo ? 'border-primary bg-primary/5' : 'border-border bg-secondary/30',
                  )}>
                    {plan.ativo && (
                      <div className="absolute top-0 right-0 bg-primary text-white text-[10px] font-bold px-2 py-0.5 rounded-bl-lg">ATIVO</div>
                    )}
                    <div className="flex justify-between items-start mb-2">
                      <h3 className="font-bold text-lg">{plan.nome}</h3>
                      <span className="text-xl font-bold text-primary">
                        {plan.preco.toLocaleString('pt-PT', GRUPO_KZ)} Kz
                        <span className="text-sm text-muted-foreground font-normal">/mês</span>
                      </span>
                    </div>
                    {plan.beneficios && (
                      <p className="text-sm text-muted-foreground mb-4">{plan.beneficios}</p>
                    )}
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-foreground font-semibold">{plan.totalSubscritores} subscritor{plan.totalSubscritores !== 1 ? 'es' : ''}</span>
                      <Button variant="outline" size="sm" className="h-8 bg-secondary/50" onClick={() => setEditPlan(plan)}>
                        Editar
                      </Button>
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <div className="text-center py-4 text-muted-foreground text-sm">
                <p>Ainda não tens planos de subscrição.</p>
              </div>
            )}

            <div
              className="border border-border border-dashed rounded-xl p-4 flex flex-col items-center justify-center text-center text-muted-foreground min-h-[100px] hover:bg-secondary/50 hover:text-foreground transition-colors cursor-pointer"
              onClick={() => setNewPlanOpen(true)}
            >
              <Plus className="w-6 h-6 mb-2" />
              <p className="text-sm font-medium">Criar novo nível de subscrição</p>
            </div>
          </CardContent>
        </Card>
        )}
      </div>

      {/* PR 28: vendas recentes, com a etiqueta nas vendas em colaboração */}
      {user?.tipoConta === 'criador' && <div className="mb-8"><VendasRecentes /></div>}

      {/* Plan Dialogs */}
      <PlanDialog
        open={!!editPlan}
        onClose={() => setEditPlan(null)}
        mode="edit"
        plan={editPlan}
        onSaved={handlePlanSaved}
      />
      <PlanDialog
        open={newPlanOpen}
        onClose={() => setNewPlanOpen(false)}
        mode="create"
        onSaved={handlePlanSaved}
      />

      {/* Levantamento + Dados Bancários */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <Card className="bg-card border-border">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MoneyIcon className="w-5 h-5 text-green-700 dark:text-green-400" />
              Saldo para Levantamento
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="bg-green-500/10 border border-green-500/20 rounded-xl p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-widest font-semibold mb-1">Disponível para levantar</p>
              <p className="text-3xl font-extrabold text-green-700 dark:text-green-400" data-testid="withdrawal-ganhos">
                {(ganhos ?? 0).toLocaleString('pt-PT', GRUPO_KZ)} <span className="text-xl font-bold">Kz</span>
              </p>
            </div>

            <div>
              <label className="text-xs text-muted-foreground font-medium mb-1.5 block">Valor a levantar (Kz) — vazio = todos os ganhos</label>
              <Input
                inputMode="decimal"
                placeholder={(ganhos ?? 0).toLocaleString('pt-PT', GRUPO_KZ)}
                value={withdrawalValue}
                onChange={(e) => setWithdrawalValue(e.target.value)}
                className="bg-secondary border-border"
              />
              {withdrawalInfo && (
                <p className="text-xs text-muted-foreground mt-1.5" data-testid="withdrawal-min">Mínimo por pedido: <strong className="text-foreground">{withdrawalInfo.minimo.toLocaleString('pt-PT', GRUPO_KZ)} Kz</strong></p>
              )}
              <p className="text-xs text-muted-foreground mt-1.5">Os ganhos ficam reservados até o pedido ser decidido. Se for rejeitado, voltam à tua conta.</p>
            </div>

            {withdrawalError && (
              <div className="flex items-start gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-xl p-3">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                {withdrawalError}
              </div>
            )}
            {withdrawalSuccess !== null && (
              <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400 bg-green-500/10 border border-green-500/20 rounded-xl p-3">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Levantamento de <strong>{withdrawalSuccess.toLocaleString('pt-PT', GRUPO_KZ)} Kz</strong> solicitado com sucesso!
              </div>
            )}

            <Button
              className="w-full h-12 font-bold rounded-xl gap-2 bg-green-500 hover:bg-green-400 text-black shadow-none dark:shadow-[0_0_20px_rgba(34,197,94,0.3)]"
              disabled={withdrawing || (ganhos ?? 0) <= 0 || !dadosBancarios || withdrawals.some(w => w.status === 'pendente' || w.status === 'retido')}
              onClick={handleWithdrawal}
            >
              {withdrawing ? (
                'A processar...'
              ) : withdrawals.some(w => w.status === 'retido') ? (
                'Tens um levantamento por resolver'
              ) : withdrawals.some(w => w.status === 'pendente') ? (
                'Tens um levantamento pendente'
              ) : (
                <><ArrowDownToLine className="w-4 h-4" /> Solicitar Levantamento</>
              )}
            </Button>

            {withdrawals.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="text-xs text-muted-foreground uppercase tracking-widest font-semibold">Os teus levantamentos</p>
                {withdrawals.slice(0, 5).map(w => (
                  <div key={w.id} className="flex flex-wrap items-center justify-between gap-x-2 text-sm bg-secondary/50 rounded-lg px-3 py-2" data-testid={`levantamento-${w.status}-${w.id}`}>
                    <span className="font-semibold">{w.valor.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>
                    <span className="text-xs text-muted-foreground">{new Date(w.criadoEm).toLocaleDateString('pt-PT')}</span>
                    <span className={cn('text-xs font-bold capitalize', w.status === 'pago' ? 'text-green-700 dark:text-green-400' : w.status === 'rejeitado' ? 'text-destructive' : 'text-yellow-700 dark:text-yellow-400')}>{w.status}</span>
                    {w.status === 'retido' && (
                      <p className="basis-full text-xs text-muted-foreground pt-1" data-testid="levantamento-retido-detalhe">
                        Retido ao abrigo do Artigo 6.º dos Termos para Criadoras.{' '}
                        {w.motivo ? `Motivo: ${w.motivo}` : w.contacto ? `Para mais informações contacta ${w.contacto}.` : null}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {!dadosBancarios && (
              <p className="text-xs text-muted-foreground text-center">
                Tens de <button className="text-primary underline" onClick={() => setEditingBank(true)}>adicionar os teus dados bancários</button> antes de solicitar um levantamento.
              </p>
            )}
          </CardContent>
        </Card>

        <Card className="bg-card border-border">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              Dados Bancários
            </CardTitle>
            {dadosBancarios && !editingBank && (
              <Button variant="outline" size="sm" className="h-8" onClick={() => setEditingBank(true)}>
                Editar
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {bankSaved && (
              <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400 bg-green-500/10 border border-green-500/20 rounded-xl p-3 mb-4">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Dados bancários guardados com sucesso!
              </div>
            )}

            {dadosBancarios && !editingBank ? (
              <div className="bg-secondary/60 border border-border rounded-xl p-4 space-y-3">
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-0.5">Titular</p>
                  <p className="text-sm font-bold">{dadosBancarios.nomeTitular}</p>
                </div>
                <div className="h-px bg-border" />
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-0.5">Banco</p>
                  <p className="text-sm font-bold">{dadosBancarios.banco}</p>
                </div>
                <div className="h-px bg-border" />
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-0.5">IBAN</p>
                  <p className="text-sm font-bold font-mono tracking-wider">{dadosBancarios.iban}</p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {!dadosBancarios && !editingBank && (
                  <div className="text-center py-6">
                    <Building2 className="w-10 h-10 mx-auto mb-3 text-muted-foreground opacity-40" />
                    <p className="text-sm text-muted-foreground mb-4">Adiciona os teus dados bancários para receber os teus ganhos.</p>
                    <Button variant="outline" className="rounded-xl" onClick={() => setEditingBank(true)}>
                      <Plus className="w-4 h-4 mr-2" />
                      Adicionar dados bancários
                    </Button>
                  </div>
                )}

                {editingBank && (
                  <div className="space-y-3">
                    <div>
                      <label className="text-xs text-muted-foreground font-medium mb-1.5 block">Nome do titular</label>
                      <Input
                        placeholder="Nome completo do titular da conta"
                        value={bankForm.nomeTitular}
                        onChange={(e) => setBankForm(f => ({ ...f, nomeTitular: e.target.value }))}
                        className="bg-secondary border-border"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-muted-foreground font-medium mb-1.5 block">Banco</label>
                      <select
                        value={bankForm.banco}
                        onChange={(e) => setBankForm(f => ({ ...f, banco: e.target.value }))}
                        className="w-full h-10 rounded-md bg-secondary border border-border px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      >
                        <option value="">Seleciona o banco</option>
                        {ANGOLAN_BANKS.map(b => (
                          <option key={b} value={b}>{b}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs text-muted-foreground font-medium mb-1.5 block">IBAN</label>
                      <Input
                        placeholder="AO06 0000 0000 0000 0000 0000 0"
                        value={bankForm.iban}
                        onChange={(e) => setBankForm(f => ({ ...f, iban: e.target.value }))}
                        className="bg-secondary border-border font-mono tracking-wider"
                      />
                    </div>

                    {bankError && <p className="text-xs text-destructive">{bankError}</p>}

                    <div className="flex gap-2 pt-1">
                      {dadosBancarios && (
                        <Button variant="outline" className="flex-1 rounded-xl" onClick={() => { setEditingBank(false); setBankError(''); }}>
                          Cancelar
                        </Button>
                      )}
                      <Button className="flex-1 rounded-xl font-bold" onClick={handleSaveBank} disabled={bankSaving}>
                        {bankSaving ? 'A guardar...' : 'Guardar dados bancários'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
