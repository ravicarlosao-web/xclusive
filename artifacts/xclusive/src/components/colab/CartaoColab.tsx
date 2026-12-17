import { Link } from 'wouter';
import { Clock, Percent } from 'lucide-react';
import type { ColabItem } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { ESTADOS_COLAB, tempoRestante } from '@/lib/colab';

/** Resumo de uma colaboração na lista: com quem, estado, percentagem, tempo que falta e o que é a publicação. Toda a linha leva ao detalhe. */
export function CartaoColab({ item }: { item: ColabItem }) {
  const outra = item.papel === 'autora' ? item.parceira : item.autora;
  const p = item.post;
  const rascunho = item.estado !== 'pendente' && item.estado !== 'ativa' && p?.estado === 'rascunho';
  return (
    <li data-testid="colab-item" data-colab-id={item.id} data-estado={item.estado}>
      <Link href={`/colab/${item.id}`} className="flex min-h-[64px] items-start gap-3 border-b border-border px-4 py-3 hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <Avatar className="mt-0.5 h-10 w-10 shrink-0"><AvatarImage src={outra?.avatarUrl ?? ''} /><AvatarFallback>{outra?.username?.[0]?.toUpperCase() ?? '?'}</AvatarFallback></Avatar>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-sm font-semibold" data-testid="colab-item-titulo">
            {item.papel === 'autora' ? 'Convite para ' : 'Convite de '}@{outra?.username ?? ''}
          </p>
          <p className="line-clamp-2 break-words text-sm text-muted-foreground">{p?.legenda || (p ? `Publicação com ${p.totalMedia} ${p.totalMedia === 1 ? 'ficheiro' : 'ficheiros'}` : 'Publicação')}</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="rounded-full bg-secondary px-2 py-0.5 font-semibold text-foreground" data-testid="colab-item-estado">{rascunho ? `${ESTADOS_COLAB[item.estado]} · rascunho` : ESTADOS_COLAB[item.estado]}</span>
            <span className="inline-flex items-center gap-1" data-testid="colab-item-pct"><Percent className="h-3 w-3" aria-hidden="true" />{item.percentagemParceira}% para a parceira</span>
            {item.estado === 'pendente' && <span className="inline-flex items-center gap-1" data-testid="colab-item-tempo"><Clock className="h-3 w-3" aria-hidden="true" />{tempoRestante(item.expiraEm)}</span>}
          </div>
        </div>
      </Link>
    </li>
  );
}
