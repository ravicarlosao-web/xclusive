import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useGetMyPriorityMessageSettings, getGetMyPriorityMessageSettingsQueryKey, useUpdateMyPriorityMessageSettings, useGetCreatorStats, getGetCreatorStatsQueryKey } from '@workspace/api-client-react';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { PRIORITARIA, kzPrior } from '@/lib/mensagensPrioritarias';
import { textoErroServidor } from './bloqueio';

const fmt = (v: number) => v.toLocaleString('pt-PT', { maximumFractionDigits: 2 });

/** A comissão e o líquido, como o servidor os calcula (cêntimos inteiros, meio para cima): só para mostrar «recebes X Kz». */
export function liquidoDe(valor: number, taxa: number): { comissao: number; liquido: number } {
  const cent = Math.floor((valor * Math.round(taxa * 100) + 50) / 100);
  return { comissao: cent / 100, liquido: valor - cent / 100 };
}

/**
 * PR 22 — Definições > Privacidade (só criadora VERIFICADA): secção «Mensagens prioritárias» (interruptor + preço em Kz).
 * Com o interruptor global desligado (403) ou fora do caso (conta não verificada) a secção NÃO existe.
 */
export function MensagensPrioritariasDefinicao() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const elegivel = user?.tipoConta === 'criador' && !!user.verificado && !!user.mensagensPrioritariasAtivo;   // PR 26: com o interruptor desligado não há pedido nenhum
  const q = useGetMyPriorityMessageSettings({ query: { queryKey: getGetMyPriorityMessageSettingsQueryKey(), enabled: elegivel, retry: false, refetchOnWindowFocus: false } });
  const stats = useGetCreatorStats({ query: { queryKey: getGetCreatorStatsQueryKey(), enabled: elegivel && q.isSuccess } });
  const taxa = (stats.data as { taxaComissao?: number | null } | undefined)?.taxaComissao;
  const guardar = useUpdateMyPriorityMessageSettings();

  const [ativo, setAtivo] = useState(false);
  const [preco, setPreco] = useState('');
  const [estado, setEstado] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null);
  useEffect(() => { if (q.data) { setAtivo(q.data.ativo); setPreco(q.data.preco !== null ? String(q.data.preco) : ''); } }, [q.data]);

  if (!elegivel || !q.isSuccess) return null;

  const t = preco.trim();
  const valido = /^\d+$/.test(t);
  const valor = valido ? parseInt(t, 10) : null;
  const erroPreco = t === '' ? null : !valido ? 'Insere um valor inteiro em Kz.' : valor! < PRIORITARIA.precoMin ? `O preço mínimo é ${kzPrior(PRIORITARIA.precoMin)} Kz.` : valor! > PRIORITARIA.precoMax ? `O preço máximo é ${kzPrior(PRIORITARIA.precoMax)} Kz.` : null;
  const calc = valor !== null && erroPreco === null && typeof taxa === 'number' ? liquidoDe(valor, taxa) : null;

  const submeter = async () => {
    setEstado(null);
    if (ativo && (valor === null || erroPreco !== null)) { setEstado({ tipo: 'erro', texto: erroPreco ?? 'Define o preço para ligar as mensagens prioritárias.' }); return; }
    if (!ativo && erroPreco !== null) { setEstado({ tipo: 'erro', texto: erroPreco }); return; }
    try {
      const r = await guardar.mutateAsync({ data: { ativo, ...(valor !== null ? { preco: valor } : {}) } });
      queryClient.setQueryData(getGetMyPriorityMessageSettingsQueryKey(), r);
      setEstado({ tipo: 'ok', texto: 'Guardado.' });
    } catch (e) {
      setEstado({ tipo: 'erro', texto: textoErroServidor(e, 'Não foi possível guardar. Tenta novamente.') });
    }
  };

  return (
    <section aria-labelledby="prioritarias-def-titulo" className="space-y-3" data-testid="prioritarias-definicao">
      <h3 id="prioritarias-def-titulo" className="text-base font-bold">Mensagens prioritárias</h3>
      <p className="text-sm text-muted-foreground" data-testid="prioritarias-definicao-texto">
        Quem não te pode escrever de graça pode pagar para te enviar uma mensagem. Tu decides se respondes. Recebes o valor menos a comissão da plataforma.
      </p>
      <Label htmlFor="prioritarias-ativo" className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-border p-3 text-sm font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
        <span className="min-w-0">Receber mensagens prioritárias</span>
        <Switch id="prioritarias-ativo" data-testid="prioritarias-ativo" checked={ativo} onCheckedChange={(v) => { setAtivo(v); setEstado(null); }} disabled={guardar.isPending} />
      </Label>
      <div className="space-y-1.5">
        <Label htmlFor="prioritarias-preco">Preço de cada mensagem (Kz)</Label>
        <Input id="prioritarias-preco" data-testid="prioritarias-preco" inputMode="numeric" autoComplete="off" placeholder={`${PRIORITARIA.precoMin} a ${kzPrior(PRIORITARIA.precoMax)}`} value={preco} disabled={guardar.isPending}
          aria-invalid={erroPreco !== null} aria-describedby="prioritarias-preco-erro prioritarias-calculo" className="min-h-[44px]"
          onChange={(e) => { setPreco(e.target.value); setEstado(null); }} />
        <p id="prioritarias-preco-erro" role={erroPreco ? 'alert' : undefined} data-testid="prioritarias-preco-erro" className="min-h-[1rem] text-xs text-destructive">{erroPreco ?? ''}</p>
        <p id="prioritarias-calculo" data-testid="prioritarias-calculo" className="text-sm text-muted-foreground">
          {calc && typeof taxa === 'number'
            ? <>Comissão da plataforma: {fmt(taxa)}% ({fmt(calc.comissao)} Kz). Recebes <span className="font-bold text-foreground">{fmt(calc.liquido)} Kz</span> por cada mensagem.</>
            : typeof taxa === 'number' ? <>Comissão da plataforma: {fmt(taxa)}%. Escreve o preço para veres quanto recebes.</> : 'Recebes o valor menos a comissão da plataforma.'}
        </p>
      </div>
      <button type="button" data-testid="prioritarias-guardar" onClick={() => { void submeter(); }} disabled={guardar.isPending}
        className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-primary px-6 text-sm font-bold text-white transition-colors hover:bg-primary/90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {guardar.isPending ? 'A guardar…' : 'Guardar'}
      </button>
      <p role={estado?.tipo === 'erro' ? 'alert' : 'status'} data-testid="prioritarias-estado" className={`min-h-[1.25rem] text-sm ${estado?.tipo === 'erro' ? 'text-destructive' : 'text-muted-foreground'}`}>{estado?.texto ?? ''}</p>
    </section>
  );
}
