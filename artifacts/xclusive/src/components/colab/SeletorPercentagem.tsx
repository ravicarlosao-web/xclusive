import { Minus, Plus } from 'lucide-react';
import { COLAB_OMISSAO } from '@/lib/colab';

/** Percentagem da parceira: 10 a 90, de 5 em 5. Botões − e + de 44 px e uma barra; o valor lê-se por extenso para leitores de ecrã. */
export function SeletorPercentagem({ valor, onChange, nome, disabled = false }: { valor: number; onChange: (v: number) => void; nome: string; disabled?: boolean }) {
  const { percentagemMin: min, percentagemMax: max, passo } = COLAB_OMISSAO;
  const botao = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40';
  return (
    <div className="space-y-2" data-testid="colab-percentagem">
      <div className="flex items-center gap-3">
        <button type="button" className={botao} aria-label="Diminuir a percentagem da parceira" data-testid="colab-pct-menos" disabled={disabled || valor <= min} onClick={() => onChange(Math.max(min, valor - passo))}><Minus className="h-4 w-4" aria-hidden="true" /></button>
        <input type="range" min={min} max={max} step={passo} value={valor} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} data-testid="colab-pct-barra"
          aria-label={`Percentagem de ${nome}`} aria-valuetext={`${valor} por cento`} className="h-11 min-w-0 flex-1 accent-primary" />
        <button type="button" className={botao} aria-label="Aumentar a percentagem da parceira" data-testid="colab-pct-mais" disabled={disabled || valor >= max} onClick={() => onChange(Math.min(max, valor + passo))}><Plus className="h-4 w-4" aria-hidden="true" /></button>
      </div>
      <p className="text-center text-2xl font-extrabold tabular-nums" data-testid="colab-pct-valor" aria-live="polite">{valor}%</p>
    </div>
  );
}
