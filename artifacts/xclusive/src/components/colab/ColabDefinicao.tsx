import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useUpdateMyColabSettings, getGetMyColabSettingsQueryKey } from '@workspace/api-client-react';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { useColab, textoErroColab } from '@/lib/colab';

/**
 * Definições > Privacidade (só criadora verificada e com o Colab ligado): interruptor «Aceitar convites de colaboração» + ligação para os convites.
 * Com o Colab desligado (ou conta fora do caso) a secção NÃO existe.
 */
export function ColabDefinicao() {
  const { ligado, aceitaConvites } = useColab();
  const qc = useQueryClient();
  const guardar = useUpdateMyColabSettings();
  const [valor, setValor] = useState(false);
  const [estado, setEstado] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null);
  useEffect(() => { setValor(aceitaConvites); }, [aceitaConvites]);
  if (!ligado) return null;
  const mudar = async (v: boolean) => {
    setEstado(null); const antes = valor; setValor(v);
    try {
      const r = await guardar.mutateAsync({ data: { aceitaConvites: v } });
      qc.setQueryData(getGetMyColabSettingsQueryKey(), r);
      setEstado({ tipo: 'ok', texto: v ? 'Agora podes receber convites de colaboração.' : 'Deixaste de receber convites novos.' });
    } catch (e) { setValor(antes); setEstado({ tipo: 'erro', texto: textoErroColab(e, 'Não foi possível guardar. Tenta novamente.') }); }
  };
  return (
    <section aria-labelledby="colab-def-titulo" className="space-y-3" data-testid="colab-definicao">
      <h3 id="colab-def-titulo" className="text-base font-bold">Colaborações</h3>
      <p className="text-sm text-muted-foreground">Outras criadoras verificadas podem convidar-te para publicar em conjunto e dividir a receita. Só entra o que aceitares.</p>
      <Label htmlFor="colab-aceita" className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-border p-3 text-sm font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
        <span className="min-w-0">Aceitar convites de colaboração</span>
        <Switch id="colab-aceita" data-testid="colab-aceita" checked={valor} onCheckedChange={(v) => { void mudar(v); }} disabled={guardar.isPending} />
      </Label>
      <p role={estado?.tipo === 'erro' ? 'alert' : 'status'} data-testid="colab-definicao-estado" className={`min-h-[1rem] text-xs ${estado?.tipo === 'erro' ? 'text-destructive' : 'text-muted-foreground'}`}>{estado?.texto ?? ''}</p>
      <Link href="/colab" data-testid="colab-ver-convites" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Ver os meus convites e colaborações</Link>
    </section>
  );
}
