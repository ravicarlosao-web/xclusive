import { useGetCreatorTransactions, getGetCreatorTransactionsQueryKey } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { GRUPO_KZ } from '@/lib/formatarKz';

/** Tipo da venda em pt-AO (nunca o valor em bruto). */
const TIPOS: Record<string, string> = {
  subscricao: 'Subscrição', ppv: 'Desbloqueio', gorjeta: 'Gorjeta', bilhete_live: 'Bilhete de live', mensagem_prioritaria: 'Mensagem prioritária', colab_venda: 'Venda numa colaboração',
};
export const ETIQUETA_COLAB = 'Venda numa colaboração';

/**
 * Painel Criador: as vendas mais recentes (GET /creator/transactions). PR 28: as linhas que vêm de uma colaboração levam a etiqueta «Venda numa colaboração»
 * (a mesma do histórico da carteira); as vendas normais não levam nenhuma. O valor é o que a API devolve (a parte desta criadora).
 */
export function VendasRecentes() {
  const q = useGetCreatorTransactions({ page: 1 }, { query: { queryKey: getGetCreatorTransactionsQueryKey({ page: 1 }), retry: false, staleTime: 30_000 } });
  const linhas = (q.data?.transactions ?? []).slice(0, 10);
  return (
    <Card className="bg-card border-border" data-testid="vendas-recentes">
      <CardHeader><CardTitle>Vendas recentes</CardTitle></CardHeader>
      <CardContent>
        {q.isLoading ? <p className="text-sm text-muted-foreground" role="status">A carregar…</p>
          : q.isError ? <p className="text-sm text-muted-foreground" role="alert" data-testid="vendas-erro">Não foi possível carregar as vendas.</p>
          : linhas.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="vendas-vazio">Ainda sem vendas.</p>
          : (
            <ul className="divide-y divide-border" data-testid="vendas-lista">
              {linhas.map((t) => {
                const colab = !!t.colab || (t.colabId ?? null) !== null;
                return (
                  <li key={t.id} className="flex min-h-[44px] items-center justify-between gap-3 py-2" data-testid="venda-linha" data-colab={colab ? '1' : '0'}>
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
                        <span data-testid="venda-tipo">{TIPOS[t.tipo] ?? 'Venda'}</span>
                        {colab && <span className="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary" data-testid="venda-colab">{ETIQUETA_COLAB}</span>}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">{t.utilizador ? `@${t.utilizador.username}` : ''}{t.utilizador ? ' · ' : ''}{new Date(t.criadoEm).toLocaleDateString('pt-PT')}</p>
                    </div>
                    <span className="shrink-0 font-mono text-sm font-bold" data-testid="venda-valor">{Number(t.valor).toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>
                  </li>
                );
              })}
            </ul>
          )}
      </CardContent>
    </Card>
  );
}
