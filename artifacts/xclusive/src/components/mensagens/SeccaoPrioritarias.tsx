import { useEffect, useRef } from 'react';
import { Link } from 'wouter';
import { useListPendingPriorityMessages, getListPendingPriorityMessagesQueryKey } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuth } from '@/contexts/AuthContext';
import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { etiquetaPrioritaria } from '@/lib/mensagensPrioritarias';

/**
 * PR 22 — «Prioritárias» no topo da lista de Mensagens (só criadora verificada): as mensagens prioritárias por responder, mais recentes primeiro.
 * GET /mensagens-prioritarias/pendentes; com o interruptor desligado (403) ou sem nenhuma pendente a secção não existe e a lista fica exatamente como era.
 * Devolve também os ids das conversas listadas, para a lista normal não as repetir.
 */
export function usePendentesPrioritarias(gatilho?: string) {
  const { user } = useAuth();
  const ativo = user?.tipoConta === 'criador' && !!user.verificado && !!user.mensagensPrioritariasAtivo;   // PR 26: interruptor desligado = nenhum pedido
  const q = useListPendingPriorityMessages({
    query: { queryKey: getListPendingPriorityMessagesQueryKey(), enabled: ativo, retry: false, refetchInterval: (c) => (c.state.status === 'error' ? false : 30_000), refetchOnWindowFocus: (c) => c.state.status !== 'error' },
  });
  const pendentes = q.isSuccess ? (q.data?.pendentes ?? []) : [];
  // Quando a lista de conversas muda (por exemplo, a criadora acabou de responder) volta a perguntar, para a prioritária sair de «Prioritárias» logo; só se já há pendentes (interruptor ligado)
  const anterior = useRef(gatilho);
  useEffect(() => { if (anterior.current !== gatilho) { anterior.current = gatilho; if (q.isSuccess && pendentes.length > 0) void q.refetch(); } });   // eslint-disable-line react-hooks/exhaustive-deps
  return { pendentes, ids: new Set(pendentes.map((p) => p.conversationId)) };
}

export function SeccaoPrioritarias({ pendentes, convAberta, aoAbrir }: { pendentes: ReturnType<typeof usePendentesPrioritarias>['pendentes']; convAberta: number; aoAbrir: () => void }) {
  if (pendentes.length === 0) return null;
  return (
    <section aria-labelledby="prioritarias-titulo" data-testid="prioritarias-seccao" className="border-b border-border">
      <h2 id="prioritarias-titulo" className="flex items-center gap-2 px-4 pb-1 pt-3 text-xs font-extrabold uppercase tracking-wide text-foreground">
        <MoneyIcon className="h-5 w-5 text-primary" aria-hidden="true" /> Prioritárias <span className="font-semibold normal-case tracking-normal text-muted-foreground">({pendentes.length})</span>
      </h2>
      <ul>
        {pendentes.map((p) => {
          const nome = p.remetente.nomeExibicao ?? p.remetente.username;
          const ativa = p.conversationId === convAberta;
          return (
            <li key={p.mensagemId}>
              <Link href={`/mensagens/${p.conversationId}`} onClick={aoAbrir} data-conversa="" data-testid="prioritaria-item" aria-current={ativa ? 'page' : undefined}
                aria-label={`Mensagem prioritária de ${nome}, ${p.valor} Kz, por responder`}
                className={`flex min-h-[72px] items-center gap-3 px-4 py-3 transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${ativa ? 'bg-secondary' : ''}`}>
                <Avatar className="h-12 w-12 shrink-0 border border-border">
                  <AvatarImage src={p.remetente.avatarUrl ?? ''} />
                  <AvatarFallback>{nome[0]?.toUpperCase()}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">{nome}</span>
                  <span data-testid="prioritaria-item-etiqueta" className="block break-words text-sm font-semibold text-primary">{etiquetaPrioritaria(p.valor)}</span>
                  <span className="block text-xs text-muted-foreground">Por responder</span>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
