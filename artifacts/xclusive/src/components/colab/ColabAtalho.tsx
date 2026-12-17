import { Link } from 'wouter';
import { ChevronRight } from 'lucide-react';
import { useColab } from '@/lib/colab';

/** Painel Criador: atalho para os convites e colaborações. Só existe com o Colab ligado (criadora verificada). */
export function ColabAtalho() {
  const { ligado } = useColab();
  if (!ligado) return null;
  return (
    <Link href="/colab" data-testid="link-colab"
      className="mb-8 flex min-h-[44px] items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className="min-w-0">
        <span className="block font-semibold">Colaborações</span>
        <span className="block text-sm text-muted-foreground">Convites, publicações em conjunto e a divisão da receita.</span>
      </span>
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}
