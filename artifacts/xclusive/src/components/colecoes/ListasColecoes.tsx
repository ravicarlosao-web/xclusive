import { Link } from 'wouter';
import { BotaoTornarCriadorMovel } from '@/components/shared/BotaoTornarCriadorMovel';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { useGetColecoesResumo } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';

export type ListaId = 'assinaturas' | 'comprado';

/** Coluna das listas das Coleções (à esquerda em lg+; no telemóvel é o ecrã inicial): cada lista é uma ligação com nome, contagem e, nas Assinaturas, uma pilha de até 3 avatares. */
export function ListasColecoes({ ativa, onVoltar }: { ativa: ListaId | null; onVoltar: () => void }) {
  const q = useGetColecoesResumo({ query: { queryKey: ['/api/me/colecoes/resumo'], retry: 1, refetchOnMount: 'always' } });
  const r = q.data;
  const linhas: Array<{ id: ListaId; nome: string; contagem: string; avatares: string[] }> = [
    { id: 'assinaturas', nome: 'Assinaturas', contagem: r ? `${r.assinaturas.total} ${r.assinaturas.total === 1 ? 'criadora' : 'criadoras'}` : '…', avatares: r?.assinaturas.avatares ?? [] },
    // «Comprado»: sem pilha (as miniaturas poderiam revelar conteúdo; na dúvida, nada)
    { id: 'comprado', nome: 'Comprado', contagem: r ? `${r.comprado.total} ${r.comprado.total === 1 ? 'conteúdo' : 'conteúdos'}` : '…', avatares: [] },
  ];
  return (
    <aside aria-label="Listas das Coleções" data-testid="colecoes-listas" className="flex w-full shrink-0 flex-col border-border bg-card lg:h-full lg:w-[320px] lg:border-r">
      <div className="@container flex h-16 shrink-0 items-center gap-1 border-b border-border px-2 lg:px-4">
        <button type="button" onClick={onVoltar} aria-label="Voltar" data-testid="colecoes-voltar-listas" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"><ArrowLeft className="h-5 w-5" aria-hidden="true" /></button>
        <h1 className="px-2 text-lg font-bold lg:px-0">Coleções</h1>
        <div className="ml-auto shrink-0"><BotaoTornarCriadorMovel /></div>
      </div>
      <nav aria-label="Listas" className="flex-1 overflow-y-auto p-2">
        <ul className="flex flex-col gap-1">
          {linhas.map((l) => (
            <li key={l.id}>
              <Link href={`/colecoes/${l.id}`} aria-current={ativa === l.id ? 'page' : undefined} data-testid={`lista-${l.id}`}
                className={cn('flex min-h-[64px] items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', ativa === l.id && 'bg-secondary')}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{l.nome}</span>
                  <span className="block text-sm text-muted-foreground" data-testid={`lista-${l.id}-contagem`}>{l.contagem}</span>
                </span>
                {l.avatares.length > 0 && (
                  <span className="flex shrink-0 -space-x-2" data-testid={`lista-${l.id}-pilha`} aria-hidden="true">
                    {l.avatares.map((u, i) => <Avatar key={`${u}-${i}`} className="h-8 w-8 border-0 ring-2 ring-card"><AvatarImage src={u} alt="" className="object-cover" /><AvatarFallback className="text-xs">•</AvatarFallback></Avatar>)}
                  </span>
                )}
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground lg:hidden" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}
