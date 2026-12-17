import { Link } from 'wouter';
import { Users } from 'lucide-react';
import type { PostColaboracao } from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';

/**
 * Etiqueta «Colab com @utilizadora». Guiada pelos dados: só existe quando o servidor devolve `colaboracao` (isto é, colab ativa; nunca em publicações normais).
 * A etiqueta nomeia a OUTRA criadora: para uma das duas é a colega; para quem vê de fora, é a parceira (ou, num perfil, a outra face do dono do perfil `de`).
 * Em células pequenas (`compacta`) mostra só um selo com o nome para não alterar a grelha.
 */
export function outraCriadora(c: PostColaboracao, de?: string | null): string | null {
  const a = c.autora?.username ?? null; const p = c.parceira?.username ?? null;
  if (de && de === p) return a;
  return p ?? a;
}

export function EtiquetaColab({ colab, de, compacta = false, className = '' }: { colab?: PostColaboracao | null; de?: string | null; compacta?: boolean; className?: string }) {
  const { user } = useAuth();
  if (!colab) return null;
  const sou = user && (user.username === colab.autora?.username || user.username === colab.parceira?.username) ? user.username : null;
  const outra = outraCriadora(colab, sou ?? de);
  if (!outra) return null;
  if (compacta) {
    return (
      <span className={`pointer-events-none absolute left-1 top-1 flex max-w-[calc(100%-0.5rem)] items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-white ${className}`} data-testid="colab-etiqueta">
        <Users className="h-3 w-3 shrink-0" aria-hidden="true" /><span className="truncate"><span className="sr-only">Colab com </span>@{outra}</span>
      </span>
    );
  }
  return (
    <p className={`flex min-w-0 items-center gap-1.5 px-4 pb-2 text-xs font-semibold text-muted-foreground ${className}`} data-testid="colab-etiqueta">
      <Users className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 truncate">Colab com <Link href={`/perfil/${outra}`} className="text-foreground hover:underline" data-testid="colab-etiqueta-link">@{outra}</Link></span>
    </p>
  );
}
