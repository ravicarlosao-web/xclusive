import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { CheckCircle2, XCircle, Plug, Landmark, ArrowRightLeft, Save, X, Plus, Eye } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';

type Fornecedor = 'kursipay' | 'sellorapay';
interface Motivo { codigo: string; ok: boolean; texto: string }
interface EstadoFornecedor {
  id: Fornecedor; nome: string; pronto: boolean; motivos: Motivo[]; avisos: string[];
  ligacao: { testavel: boolean; testadaEm: string | null; ok: boolean | null; recente: boolean };
  webhook: { ultimoEventoEm: string | null; confirmado: boolean };
  minimo: { valor: number; piso: number; editavel: boolean };
}
interface Visao {
  fornecedorAtivo: Fornecedor; souSuperadmin: boolean; recargasAtivas: boolean;
  fornecedores: Record<Fornecedor, EstadoFornecedor>;
  sellorapay: { minimo: number; maximo: number; piso: number; listaTeste: { id: number; username: string | null }[]; listaTesteVazia: boolean };
  trocas: { id: number; em: string; admin: string | null; antes: string | null; depois: string | null; abertoATodos: boolean }[];
  contagens: { ultimas24h: Record<string, Record<string, number>>; ultimos7dias: Record<string, Record<string, number>> };
  aRever: number;
}
interface ItemARever { id: number; fornecedor: Fornecedor; userId: number; username: string; valor: number; referencia: string; motivo: string | null; motivoTexto: string; criadoEm: string; emRevisaoDesde: string | null; podeDecidir: boolean; nota: string | null }
interface Diferenca { campo: string; nosso: string | number | null; fornecedor: string | number | boolean | null; igual: boolean | null }
interface Detalhe {
  nosso: { id: number; fornecedor: Fornecedor; username: string; valor: number; referencia: string; status: string; estadoLocal: string | null; motivoTexto: string; idExterno: string | null; contaAtiva: boolean; criadoEm: string };
  podeDecidir: boolean; nota: string | null; souSuperadmin: boolean; podeCreditar?: boolean; motivoNaoCreditar?: string | null;
  consulta: null | { ok: false; mensagem: string } | { ok: true; diferencas: Diferenca[] };
}

const NOME: Record<Fornecedor, string> = { kursipay: 'kursiPay', sellorapay: 'Sellorapay' };
const ESTADOS: [string, string][] = [['aprovado', 'Creditados'], ['pendente', 'Pendentes (manual)'], ['processando', 'Em curso'], ['revisao_manual', 'A rever'], ['rejeitado', 'Rejeitados']];
const kz = (n: number) => `${n.toLocaleString('pt-PT')} Kz`;
const data = (s: string | null) => (s ? format(new Date(s), 'dd/MM/yyyy HH:mm') : '—');
const valorCelula = (v: Diferenca['nosso'] | Diferenca['fornecedor']) => (v === null || v === undefined ? '—' : typeof v === 'boolean' ? (v ? 'Sim' : 'Não') : String(v));
const ROJO = 'bg-red-700 text-white hover:bg-red-800 border-red-700';
const msg = (e: unknown, por: string) => (e instanceof Error && e.message ? e.message : por);

function Passo({ ok, texto }: { ok: boolean; texto: string }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-500" aria-hidden="true" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />}
      <span><span className="sr-only">{ok ? 'Cumprido: ' : 'Por cumprir: '}</span>{texto}</span>
    </li>
  );
}

export default function Pagamentos() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: v, isLoading, isError } = useQuery<Visao>({ queryKey: ['pagamentos'], queryFn: () => adminApi.getPagamentos() });
  const { data: aRever } = useQuery<{ data: ItemARever[]; total: number }>({ queryKey: ['pagamentos', 'a-rever'], queryFn: () => adminApi.getPagamentosARever() });
  const super_ = !!v?.souSuperadmin;
  const gatilho = useRef<string | null>(null);   // o botão que abriu a janela: o foco volta para ele ao fechar (Esc ou Cancelar)
  const devolverFoco = (ev: Event) => { ev.preventDefault(); const id = gatilho.current; if (id) window.setTimeout(() => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus(), 0); };
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ['pagamentos'] }); };

  // ── Troca de fornecedor ──
  const [destino, setDestino] = useState<Fornecedor | null>(null);
  const [confirmo, setConfirmo] = useState(false);
  const [confirmoTodos, setConfirmoTodos] = useState(false);
  const [erroTroca, setErroTroca] = useState('');
  const abrirATodos = destino === 'sellorapay' && !!v?.sellorapay.listaTesteVazia;
  const fecharTroca = () => { setDestino(null); setConfirmo(false); setConfirmoTodos(false); setErroTroca(''); };
  const trocar = useMutation({
    mutationFn: () => adminApi.trocarFornecedorAtivo({ fornecedor: destino!, confirmo: true, ...(abrirATodos ? { confirmoAbrirATodos: true } : {}) }),
    onSuccess: () => { toast({ title: `Fornecedor ativo: ${NOME[destino!]}` }); fecharTroca(); recarregar(); },
    onError: (e) => setErroTroca(msg(e, 'Não foi possível trocar o fornecedor.')),
  });

  // ── Carregamento de saldo (interruptor) ──
  const [pedidoRecargas, setPedidoRecargas] = useState<boolean | null>(null);   // o estado PARA que o admin quer passar (a janela de confirmação)
  const [erroRecargas, setErroRecargas] = useState('');
  const fecharRecargas = () => { setPedidoRecargas(null); setErroRecargas(''); };
  const alterarRecargas = useMutation({
    mutationFn: (ativo: boolean) => adminApi.alterarRecargasPagamentos(ativo),
    onSuccess: (_r, ativo) => { toast({ title: ativo ? 'Carregamento de saldo ativo' : 'Carregamento de saldo em manutenção' }); fecharRecargas(); recarregar(); },
    onError: (e) => setErroRecargas(msg(e, 'Não foi possível alterar o carregamento de saldo.')),
  });

  // ── Teste de ligação ──
  const [resTeste, setResTeste] = useState<{ ok: boolean; mensagem: string } | null>(null);
  const testar = useMutation({
    mutationFn: (f: Fornecedor) => adminApi.testarLigacaoPagamentos(f),
    onSuccess: (r: { ok: boolean; mensagem: string }) => { setResTeste({ ok: r.ok, mensagem: r.mensagem }); recarregar(); },
    onError: (e) => setResTeste({ ok: false, mensagem: msg(e, 'Não foi possível testar a ligação.') }),
  });

  // ── Mínimo ──
  const [minimo, setMinimo] = useState('');
  const [erroMin, setErroMin] = useState('');
  useEffect(() => { if (v) setMinimo(String(v.sellorapay.minimo)); }, [v?.sellorapay.minimo]);   // eslint-disable-line react-hooks/exhaustive-deps
  const guardarMin = useMutation({
    mutationFn: () => adminApi.alterarMinimoPagamentos('sellorapay', Number(minimo)),
    onSuccess: () => { setErroMin(''); toast({ title: 'Mínimo da Sellorapay guardado' }); recarregar(); },
    onError: (e) => setErroMin(msg(e, 'Não foi possível guardar o mínimo.')),
  });
  const minimoNumero = /^\d+$/.test(minimo.trim()) ? Number(minimo) : NaN;

  // ── Lista de teste ──
  const [novo, setNovo] = useState('');
  const [ids, setIds] = useState<number[] | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [erroLista, setErroLista] = useState('');
  const [confirmoVazia, setConfirmoVazia] = useState(false);
  useEffect(() => { if (v) { setIds(v.sellorapay.listaTeste.map((u) => u.id)); setExtra([]); } }, [v?.sellorapay.listaTeste]);   // eslint-disable-line react-hooks/exhaustive-deps
  const nomesAtuais = new Map((v?.sellorapay.listaTeste ?? []).map((u) => [u.id, u.username ?? `#${u.id}`]));
  const adicionar = () => {
    const t = novo.trim().replace(/^@/, '');
    if (!t) return;
    if (/^\d+$/.test(t)) setIds((l) => [...new Set([...(l ?? []), Number(t)])]);
    else setExtra((l) => [...new Set([...l, t.toLowerCase()])]);
    setNovo(''); setErroLista('');
  };
  const total = (ids?.length ?? 0) + extra.length;
  const vaiFicarVazia = total === 0 && v?.fornecedorAtivo === 'sellorapay';
  const alteradaLista = !!v && (extra.length > 0 || JSON.stringify([...(ids ?? [])].sort((a, b) => a - b)) !== JSON.stringify(v.sellorapay.listaTeste.map((u) => u.id).sort((a, b) => a - b)));
  const guardarLista = useMutation({
    mutationFn: () => adminApi.alterarListaTestePagamentos({ ids: ids ?? [], usernames: extra, ...(vaiFicarVazia ? { confirmoAbrirATodos: true } : {}) }),
    onSuccess: () => { setErroLista(''); setConfirmoVazia(false); toast({ title: 'Lista de teste guardada' }); recarregar(); },
    onError: (e) => setErroLista(msg(e, 'Não foi possível guardar a lista de teste.')),
  });

  // ── A rever ──
  const [aberto, setAberto] = useState<number | null>(null);
  const detalhe = useQuery<Detalhe>({ queryKey: ['pagamentos', 'a-rever', aberto], queryFn: () => adminApi.getPagamentoARever(aberto!), enabled: aberto !== null, staleTime: 0, gcTime: 0 });
  const [acao, setAcao] = useState<'creditar' | 'rejeitar' | null>(null);
  const [justificacao, setJustificacao] = useState('');
  const [erroAcao, setErroAcao] = useState('');
  const fecharDetalhe = () => { setAberto(null); setAcao(null); setJustificacao(''); setErroAcao(''); };
  const decidir = useMutation({
    mutationFn: () => adminApi.decidirPagamentoARever(aberto!, acao!, justificacao.trim()),
    onSuccess: () => { toast({ title: acao === 'creditar' ? 'Carregamento creditado' : 'Carregamento rejeitado' }); fecharDetalhe(); recarregar(); },
    onError: (e) => setErroAcao(msg(e, 'Não foi possível concluir a ação.')),
  });

  if (isLoading) return <p className="text-muted-foreground" role="status">A carregar…</p>;
  if (isError || !v) return <p className="text-destructive" role="alert" data-testid="pagamentos-erro">Não foi possível carregar os pagamentos.</p>;
  const fornecedores: Fornecedor[] = ['sellorapay', 'kursipay'];

  return (
    <div className="space-y-6" data-testid="pagina-pagamentos">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Pagamentos</h1>
        <p className="text-muted-foreground">Fornecedor dos carregamentos automáticos, estado de cada fornecedor e pagamentos a rever.</p>
      </div>
      {!super_ && <p className="rounded-md border border-border bg-card/50 p-3 text-sm" role="note" data-testid="pagamentos-so-superadmin">Só o superadmin pode alterar os pagamentos. Podes ver o estado e os pagamentos a rever.</p>}

      <Card className="border-border" data-testid="cartao-recargas">
        <CardHeader>
          <CardTitle>Carregamento de saldo</CardTitle>
          <CardDescription>Quando está em manutenção, os utilizadores veem um aviso ao carregar saldo. O saldo existente continua a funcionar.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-card/50 p-4">
            <div className="min-w-0 space-y-0.5">
              <Label className="text-base" htmlFor="recargas-interruptor">Carregamento de saldo</Label>
              <p className="text-sm text-muted-foreground" id="recargas-estado" data-testid="recargas-estado">{v.recargasAtivas ? 'Ativo' : 'Em manutenção'}</p>
            </div>
            <Switch id="recargas-interruptor" data-testid="recargas-interruptor" className="h-8 w-12 border-[6px] p-[2px] bg-clip-padding" checked={v.recargasAtivas} disabled={!super_ || alterarRecargas.isPending} aria-describedby="recargas-estado"
              onCheckedChange={(c) => { setErroRecargas(''); gatilho.current = 'recargas-interruptor'; setPedidoRecargas(c); }} />
          </div>
        </CardContent>
      </Card>

      <Card className="border-border" data-testid="cartao-ativo">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Landmark className="h-5 w-5" aria-hidden="true" />Fornecedor ativo</CardTitle>
          <CardDescription>É o fornecedor dos carregamentos novos. A troca só afeta carregamentos novos: os que estão pendentes continuam no fornecedor em que foram criados, e os webhooks e o varredor de ambos os fornecedores continuam sempre ativos.</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-2xl font-bold" data-testid="fornecedor-ativo">{NOME[v.fornecedorAtivo]}</p>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {fornecedores.map((f) => {
          const e = v.fornecedores[f], ativo = v.fornecedorAtivo === f;
          // A troca PARA a kursiPay é sempre permitida (reversão de emergência: «kursipay» é o estado por omissão); para a Sellorapay exige «pronto».
          const bloqueio = ativo ? 'Já é o fornecedor ativo.' : !super_ ? 'Só o superadmin pode trocar o fornecedor.' : f !== 'kursipay' && !e.pronto ? `Ainda não está pronta: ${e.motivos.filter((m) => !m.ok).map((m) => m.texto).join(' ')}` : '';
          return (
            <Card key={f} className="border-border" data-testid={`cartao-${f}`}>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle>{e.nome}</CardTitle>
                  <div className="flex gap-2">
                    {ativo && <Badge className="border-transparent bg-green-700 text-white hover:bg-green-700" data-testid={`ativo-${f}`}>Ativo</Badge>}
                    <Badge variant={e.pronto ? 'secondary' : 'outline'} className={e.pronto ? 'text-green-500' : 'border-amber-500 text-amber-500'} data-testid={`pronto-${f}`}>{e.pronto ? 'Pronto' : 'Não está pronto'}</Badge>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <ul className="space-y-2" data-testid={`motivos-${f}`}>{e.motivos.map((m) => <Passo key={m.codigo} ok={m.ok} texto={m.texto} />)}</ul>
                {e.avisos.map((a) => <p key={a} className="text-xs text-muted-foreground">{a}</p>)}
                <p className="text-sm text-muted-foreground">Último evento do webhook: <span data-testid={`webhook-${f}`}>{data(e.webhook.ultimoEventoEm)}</span>{e.ligacao.testavel && <> · Ligação testada: <span data-testid={`ligacao-${f}`}>{data(e.ligacao.testadaEm)}{e.ligacao.ok === false ? ' (falhou)' : ''}</span></>}</p>
                <div className="flex flex-wrap gap-2">
                  {e.ligacao.testavel && (
                    <Button type="button" variant="outline" className="min-h-10" disabled={!super_ || testar.isPending} onClick={() => { setResTeste(null); testar.mutate(f); }} data-testid={`testar-${f}`}>
                      <Plug className="mr-2 h-4 w-4" aria-hidden="true" />{testar.isPending ? 'A testar…' : 'Testar ligação'}
                    </Button>
                  )}
                  <Button type="button" variant="outline" className="min-h-10 border-primary" disabled={!!bloqueio} aria-describedby={bloqueio ? `bloqueio-${f}` : undefined} onClick={() => { setErroTroca(''); gatilho.current = `trocar-${f}`; setDestino(f); }} data-testid={`trocar-${f}`}>
                    <ArrowRightLeft className="mr-2 h-4 w-4" aria-hidden="true" />{f === 'kursipay' ? 'Desligar a Sellorapay e voltar à kursiPay' : `Tornar ${e.nome} o fornecedor ativo`}
                  </Button>
                </div>
                {f === 'kursipay' && !ativo && <p className="text-xs text-muted-foreground" data-testid="reversao-kursipay">Voltar à kursiPay é sempre permitido (reversão de emergência), mesmo sem estar pronta.</p>}
                {bloqueio && <p id={`bloqueio-${f}`} className="text-sm text-muted-foreground" data-testid={`bloqueio-${f}`}>{bloqueio}</p>}
                {f === 'sellorapay' && resTeste && <p role="status" className={resTeste.ok ? 'text-sm text-green-500' : 'text-sm text-destructive'} data-testid="resultado-teste">{resTeste.mensagem}</p>}

                <div className="border-t border-border pt-4">
                  <Label htmlFor={`minimo-${f}`} className="text-xs uppercase tracking-wider text-muted-foreground">Mínimo por carregamento (Kz)</Label>
                  {e.minimo.editavel ? (
                    <>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <Input id={`minimo-${f}`} data-testid="minimo-valor" inputMode="numeric" value={minimo} onChange={(ev) => { setMinimo(ev.target.value.replace(/\D/g, '')); setErroMin(''); }} disabled={!super_}
                          aria-describedby="minimo-ajuda" className="w-40 bg-card" />
                        <Button type="button" className="min-h-10" disabled={!super_ || guardarMin.isPending || !Number.isInteger(minimoNumero) || minimoNumero === e.minimo.valor} onClick={() => guardarMin.mutate()} data-testid="minimo-guardar"><Save className="mr-2 h-4 w-4" aria-hidden="true" />Guardar mínimo</Button>
                      </div>
                      <p id="minimo-ajuda" className="mt-1.5 text-xs text-muted-foreground" data-testid="minimo-piso">Atual: {kz(e.minimo.valor)} · Piso do fornecedor: {kz(e.minimo.piso)} (não pode ser inferior) · Máximo: {kz(v.sellorapay.maximo)}.</p>
                      {erroMin && <p role="alert" className="mt-1 text-sm text-destructive" data-testid="minimo-erro">{erroMin}</p>}
                    </>
                  ) : (
                    <p className="mt-1.5 text-sm" data-testid="minimo-fixo">{kz(e.minimo.valor)} <span className="text-muted-foreground">(o do carregamento manual; não se altera aqui)</span></p>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card className="border-border" data-testid="cartao-lista-teste">
        <CardHeader>
          <CardTitle>Lista de teste da Sellorapay</CardTitle>
          <CardDescription>Só estes utilizadores veem a Sellorapay enquanto a lista não estiver vazia. <strong>Lista vazia = todos os utilizadores.</strong> Máximo de 50.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {total === 0 ? <p className="text-sm" data-testid="lista-vazia">A lista está vazia: a Sellorapay, quando for o fornecedor ativo, abre-se a todos os utilizadores.</p> : (
            <ul className="flex flex-wrap gap-2" data-testid="lista-teste">
              {(ids ?? []).map((id) => (
                <li key={id} className="flex items-center gap-1 rounded-md border border-border bg-card/50 py-1 pl-2.5 pr-1 text-sm"><span className="font-mono">@{nomesAtuais.get(id) ?? `#${id}`}</span>
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={!super_} aria-label={`Retirar ${nomesAtuais.get(id) ?? `#${id}`} da lista`} onClick={() => setIds((l) => (l ?? []).filter((x) => x !== id))}><X className="h-4 w-4" aria-hidden="true" /></Button></li>
              ))}
              {extra.map((n) => (
                <li key={n} className="flex items-center gap-1 rounded-md border border-dashed border-border py-1 pl-2.5 pr-1 text-sm"><span className="font-mono">@{n}</span>
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={`Retirar ${n} da lista`} onClick={() => setExtra((l) => l.filter((x) => x !== n))}><X className="h-4 w-4" aria-hidden="true" /></Button></li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="lista-novo" className="text-xs uppercase tracking-wider text-muted-foreground">Adicionar (nome de utilizador ou número)</Label>
              <Input id="lista-novo" data-testid="lista-novo" value={novo} disabled={!super_} autoComplete="off" spellCheck={false} onChange={(e) => setNovo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); adicionar(); } }} className="w-64 bg-card" />
            </div>
            <Button type="button" variant="outline" className="min-h-10" disabled={!super_ || !novo.trim()} onClick={adicionar} data-testid="lista-adicionar"><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Adicionar</Button>
          </div>
          {vaiFicarVazia && alteradaLista && (
            <label className="flex items-start gap-2 text-sm"><Checkbox checked={confirmoVazia} onCheckedChange={(c) => setConfirmoVazia(c === true)} data-testid="lista-confirmo-todos" className="mt-0.5" />
              <span>Confirmo que quero esvaziar a lista com a Sellorapay ativa: fica aberta a <strong>todos</strong> os utilizadores.</span></label>
          )}
          {erroLista && <p role="alert" className="text-sm text-destructive" data-testid="lista-erro">{erroLista}</p>}
          <Button type="button" className="min-h-10" disabled={!super_ || !alteradaLista || guardarLista.isPending || (vaiFicarVazia && !confirmoVazia)} onClick={() => guardarLista.mutate()} data-testid="lista-guardar"><Save className="mr-2 h-4 w-4" aria-hidden="true" />Guardar lista de teste</Button>
        </CardContent>
      </Card>

      <Card className="border-border" data-testid="cartao-contagens">
        <CardHeader><CardTitle>Carregamentos por fornecedor</CardTitle><CardDescription>Contagem por estado (carregamentos criados nas últimas 24 horas e nos últimos 7 dias).</CardDescription></CardHeader>
        <CardContent className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          {([['ultimas24h', 'Últimas 24 horas'], ['ultimos7dias', 'Últimos 7 dias']] as const).map(([k, titulo]) => (
            <table key={k} className="w-full text-sm" data-testid={`contagens-${k}`}>
              <caption className="pb-2 text-left font-medium">{titulo}</caption>
              <thead><tr className="text-left text-muted-foreground"><th scope="col" className="py-1 pr-2 font-medium">Estado</th><th scope="col" className="py-1 pr-2 font-medium">kursiPay</th><th scope="col" className="py-1 font-medium">Sellorapay</th></tr></thead>
              <tbody>{ESTADOS.map(([s, nome]) => (<tr key={s} className="border-t border-border"><th scope="row" className="py-1 pr-2 text-left font-normal">{nome}</th><td className="py-1 pr-2">{v.contagens[k].kursipay?.[s] ?? 0}</td><td className="py-1">{v.contagens[k].sellorapay?.[s] ?? 0}</td></tr>))}</tbody>
            </table>
          ))}
        </CardContent>
      </Card>

      <Card className="border-border" data-testid="cartao-trocas">
        <CardHeader><CardTitle>Últimas trocas de fornecedor</CardTitle></CardHeader>
        <CardContent>
          {v.trocas.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="trocas-vazio">Ainda não houve trocas.</p> : (
            <ul className="space-y-2" data-testid="trocas-lista">
              {v.trocas.map((t) => (
                <li key={t.id} className="flex flex-wrap items-baseline gap-x-3 text-sm"><span className="whitespace-nowrap text-muted-foreground">{data(t.em)}</span><span>{t.admin ?? '—'}: {t.antes ? NOME[t.antes as Fornecedor] : '—'} → {t.depois ? NOME[t.depois as Fornecedor] : '—'}{t.abertoATodos && <Badge variant="outline" className="ml-2 border-amber-500 text-amber-500">aberto a todos</Badge>}</span></li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="border-border" data-testid="cartao-a-rever">
        <CardHeader><CardTitle>Pagamentos a rever</CardTitle><CardDescription>Carregamentos que ficaram em revisão manual (nunca são creditados sozinhos). O superadmin decide, com justificação, depois de uma nova consulta ao fornecedor.</CardDescription></CardHeader>
        <CardContent>
          {!aRever || aRever.data.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="a-rever-vazio">Não há pagamentos a rever.</p> : (
            <ul className="divide-y divide-border" data-testid="a-rever-lista">
              {aRever.data.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid={`a-rever-${i.id}`}>
                  <div className="min-w-0 space-y-0.5 text-sm">
                    <p><Badge variant="outline">{NOME[i.fornecedor]}</Badge> <span className="font-semibold">{kz(i.valor)}</span> · @{i.username} · <span className="font-mono">{i.referencia}</span></p>
                    <p className="text-muted-foreground">{i.motivoTexto} · criado em {data(i.criadoEm)}</p>
                    {i.nota && <p className="text-muted-foreground" data-testid={`a-rever-nota-${i.id}`}>{i.nota}</p>}
                  </div>
                  <Button type="button" variant="outline" className="min-h-10" onClick={() => { setErroAcao(''); gatilho.current = `a-rever-abrir-${i.id}`; setAberto(i.id); }} data-testid={`a-rever-abrir-${i.id}`}><Eye className="mr-2 h-4 w-4" aria-hidden="true" />Ver detalhe</Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Confirmação da troca */}
      <Dialog open={destino !== null} onOpenChange={(o) => { if (!o) fecharTroca(); }}>
        <DialogContent data-testid="dialogo-troca" onCloseAutoFocus={devolverFoco}>
          <DialogHeader>
            <DialogTitle>Trocar o fornecedor ativo para {destino ? NOME[destino] : ''}</DialogTitle>
            <DialogDescription>Confirma o que vai acontecer:</DialogDescription>
          </DialogHeader>
          {destino === 'kursipay' && (
            <p className="rounded-md border border-amber-500 p-2 text-sm" data-testid="troca-aviso-kursipay">
              {v.fornecedores.kursipay.pronto
                ? 'Desligar a Sellorapay: os pagamentos já iniciados continuam a ser confirmados. A transferência manual continua disponível.'
                : 'Desligar a Sellorapay: os métodos automáticos ficam em “Brevemente” até a KursiPay estar pronta. Os pagamentos já iniciados continuam a ser confirmados. A transferência manual continua disponível.'}
            </p>
          )}
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>Só os carregamentos <strong>novos</strong> passam a usar a {destino ? NOME[destino] : ''}.</li>
            <li>Os carregamentos pendentes continuam no fornecedor antigo e serão creditados por ele.</li>
            <li>Os webhooks e o varredor dos dois fornecedores continuam ativos.</li>
            <li>A troca fica registada na auditoria e tem efeito imediato.</li>
          </ul>
          <label className="flex items-start gap-2 text-sm"><Checkbox checked={confirmo} onCheckedChange={(c) => setConfirmo(c === true)} data-testid="troca-confirmo" className="mt-0.5" /><span>Confirmo a troca para {destino ? NOME[destino] : ''}.</span></label>
          {abrirATodos && (
            <label className="flex items-start gap-2 rounded-md border border-amber-500 p-2 text-sm"><Checkbox checked={confirmoTodos} onCheckedChange={(c) => setConfirmoTodos(c === true)} data-testid="troca-confirmo-todos" className="mt-0.5" />
              <span><strong>A lista de teste está vazia.</strong> Ativar a Sellorapay abre-a a <strong>TODOS</strong> os utilizadores. Confirmo que quero abrir a todos.</span></label>
          )}
          {erroTroca && <p role="alert" className="text-sm text-destructive" data-testid="troca-erro">{erroTroca}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={fecharTroca}>Cancelar</Button>
            <Button type="button" disabled={!confirmo || (abrirATodos && !confirmoTodos) || trocar.isPending} onClick={() => trocar.mutate()} data-testid="troca-confirmar">{trocar.isPending ? 'A trocar…' : 'Trocar fornecedor'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pedidoRecargas !== null} onOpenChange={(o) => { if (!o) fecharRecargas(); }}>
        <DialogContent data-testid="dialogo-recargas" onCloseAutoFocus={devolverFoco}>
          <DialogHeader>
            <DialogTitle>{pedidoRecargas ? 'Ligar o carregamento de saldo?' : 'Desligar o carregamento de saldo?'}</DialogTitle>
            <DialogDescription>{pedidoRecargas ? 'Os utilizadores voltam a poder carregar.' : 'Os utilizadores deixam de poder carregar.'}</DialogDescription>
          </DialogHeader>
          {erroRecargas && <p role="alert" className="text-sm text-destructive" data-testid="recargas-erro">{erroRecargas}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={fecharRecargas} data-testid="recargas-cancelar">Cancelar</Button>
            <Button type="button" variant={pedidoRecargas ? 'outline' : 'default'} className={pedidoRecargas ? 'border-primary' : ROJO} disabled={alterarRecargas.isPending} onClick={() => alterarRecargas.mutate(pedidoRecargas === true)} data-testid="recargas-confirmar">{alterarRecargas.isPending ? 'A guardar…' : pedidoRecargas ? 'Ligar' : 'Desligar'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Detalhe do pagamento a rever */}
      <Dialog open={aberto !== null} onOpenChange={(o) => { if (!o) fecharDetalhe(); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="dialogo-a-rever" onCloseAutoFocus={devolverFoco}>
          <DialogHeader>
            <DialogTitle>Pagamento a rever #{aberto}</DialogTitle>
            <DialogDescription>Comparação entre o nosso registo e o pagamento no fornecedor (consulta só de leitura).</DialogDescription>
          </DialogHeader>
          {detalhe.isLoading && <p role="status" className="text-sm text-muted-foreground">A consultar…</p>}
          {detalhe.isError && <p role="alert" className="text-sm text-destructive">Não foi possível carregar o detalhe.</p>}
          {detalhe.data && (
            <div className="space-y-4">
              <p className="text-sm" data-testid="detalhe-resumo">{NOME[detalhe.data.nosso.fornecedor]} · {kz(detalhe.data.nosso.valor)} · @{detalhe.data.nosso.username} · <span className="font-mono">{detalhe.data.nosso.referencia}</span><br /><span className="text-muted-foreground">{detalhe.data.nosso.motivoTexto}</span></p>
              {detalhe.data.nota && <p className="rounded-md border border-border p-3 text-sm" data-testid="detalhe-nota">{detalhe.data.nota}</p>}
              {detalhe.data.consulta && !detalhe.data.consulta.ok && <p role="alert" className="text-sm text-destructive" data-testid="detalhe-consulta-erro">{detalhe.data.consulta.mensagem}</p>}
              {detalhe.data.consulta && detalhe.data.consulta.ok && (
                <table className="w-full text-sm" data-testid="detalhe-comparacao">
                  <thead><tr className="text-left text-muted-foreground"><th scope="col" className="py-1 pr-2 font-medium">Campo</th><th scope="col" className="py-1 pr-2 font-medium">O nosso registo</th><th scope="col" className="py-1 font-medium">Fornecedor</th></tr></thead>
                  <tbody>{detalhe.data.consulta.diferencas.map((d) => (
                    <tr key={d.campo} className="border-t border-border align-top"><th scope="row" className="py-1 pr-2 text-left font-normal">{d.campo}</th><td className="py-1 pr-2 break-all">{valorCelula(d.nosso)}</td>
                      <td className="py-1 break-all"><span className={d.igual === false ? 'font-semibold text-destructive' : ''}>{valorCelula(d.fornecedor)}</span>{d.igual === false && <span className="sr-only"> (diferente)</span>}</td></tr>
                  ))}</tbody>
                </table>
              )}
              {detalhe.data.podeDecidir && (
                !super_ ? <p className="text-sm text-muted-foreground">Só o superadmin pode creditar ou rejeitar.</p> : (
                  <div className="space-y-3 border-t border-border pt-3">
                    {detalhe.data.podeCreditar === false && detalhe.data.motivoNaoCreditar && <p className="text-sm text-muted-foreground" data-testid="detalhe-nao-creditar">Não se pode creditar: {detalhe.data.motivoNaoCreditar}</p>}
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" className="min-h-10" variant={acao === 'creditar' ? 'default' : 'outline'} disabled={detalhe.data.podeCreditar === false} onClick={() => { setAcao('creditar'); setErroAcao(''); }} data-testid="acao-creditar">Creditar</Button>
                      <Button type="button" variant="outline" className={`min-h-10 ${acao === 'rejeitar' ? ROJO : ''}`} onClick={() => { setAcao('rejeitar'); setErroAcao(''); }} data-testid="acao-rejeitar">Rejeitar</Button>
                    </div>
                    {acao && (
                      <div className="space-y-2">
                        <Label htmlFor="justificacao">Justificação (mínimo 10 caracteres) — fica na auditoria</Label>
                        <Textarea id="justificacao" data-testid="justificacao" value={justificacao} maxLength={500} onChange={(e) => { setJustificacao(e.target.value); setErroAcao(''); }} className="bg-card" />
                        <p className="text-xs text-muted-foreground">{acao === 'creditar' ? `Antes de creditar, o servidor volta a consultar a ${NOME[detalhe.data.nosso.fornecedor]}: só credita se o pagamento estiver pago e coincidir. Credita uma só vez.` : 'Rejeitar não desfaz nenhum crédito já feito.'}</p>
                        {erroAcao && <p role="alert" className="text-sm text-destructive" data-testid="acao-erro">{erroAcao}</p>}
                        <Button type="button" className={`min-h-10 ${acao === 'rejeitar' ? ROJO : ''}`} variant={acao === 'rejeitar' ? 'outline' : 'default'} disabled={justificacao.trim().length < 10 || decidir.isPending} onClick={() => decidir.mutate()} data-testid="acao-confirmar">
                          {decidir.isPending ? 'A processar…' : acao === 'creditar' ? 'Confirmar: creditar' : 'Confirmar: rejeitar'}
                        </Button>
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
