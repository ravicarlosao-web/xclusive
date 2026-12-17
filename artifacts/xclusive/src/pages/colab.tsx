import { useState } from 'react';
import { useListColabs } from '@workspace/api-client-react';
import type { ColabItem } from '@workspace/api-client-react';
import { FeedHeader } from '@/components/feed/FeedHeader';
import { Pilulas } from '@/components/shared/Pilulas';
import { CartaoColab } from '@/components/colab/CartaoColab';
import { useColab } from '@/lib/colab';
import NotFound from '@/pages/not-found';

type Aba = 'recebidos' | 'enviados' | 'ativas';
const ABAS: { id: Aba; rotulo: string }[] = [{ id: 'recebidos', rotulo: 'Recebidos' }, { id: 'enviados', rotulo: 'Enviados' }, { id: 'ativas', rotulo: 'Ativas' }];
const VAZIO: Record<Aba, string> = {
  recebidos: 'Não tens convites à espera. Quando outra criadora te convidar, aparece aqui.',
  enviados: 'Ainda não enviaste convites. No passo final de uma nova publicação podes convidar uma criadora.',
  ativas: 'Ainda não tens colaborações ativas.',
};

function Lista({ aba }: { aba: Aba }) {
  const params = aba === 'recebidos' ? { papel: 'parceira' as const, estado: 'pendente' as const, limite: 50 } : aba === 'enviados' ? { papel: 'autora' as const, limite: 50 } : { papel: 'todas' as const, estado: 'ativa' as const, limite: 50 };
  const q = useListColabs(params, { query: { retry: false, refetchOnWindowFocus: false } as never });
  if (q.isLoading) return <div className="space-y-3 p-4" aria-busy="true" role="status" aria-label="A carregar">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-secondary" />)}</div>;
  if (q.isError) return (
    <div role="alert" className="px-6 py-12 text-center" data-testid="colab-erro">
      <p className="mb-3 text-sm text-muted-foreground">Não foi possível carregar as colaborações.</p>
      <button type="button" onClick={() => { void q.refetch(); }} className="min-h-[44px] rounded-full border border-border px-5 text-sm font-semibold hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Tentar novamente</button>
    </div>
  );
  // «Enviados»: convites à espera + os devolvidos (recusado/expirado/cancelado) que ainda são rascunho; o que já foi publicado ou terminou sai da lista.
  const todos: ColabItem[] = q.data?.colaboracoes ?? [];
  const itens = aba === 'enviados' ? todos.filter((c) => c.estado === 'pendente' || (['recusada', 'expirada', 'cancelada'].includes(c.estado) && c.post?.estado === 'rascunho')) : todos;
  if (itens.length === 0) return <p className="px-6 py-12 text-center text-sm text-muted-foreground" data-testid="colab-vazio">{VAZIO[aba]}</p>;
  return <ul data-testid="colab-lista">{itens.map((c) => <CartaoColab key={c.id} item={c} />)}</ul>;
}

/** Caixa de convites e colaborações. Só existe com o Colab ligado e para criadoras verificadas; fora disso é «Página não encontrada». */
export default function Colab() {
  const colab = useColab();
  const [aba, setAba] = useState<Aba>('recebidos');
  if (colab.carregando) return <div><FeedHeader titulo="Colaborações" semMenu /><div className="p-4" role="status" aria-busy="true"><div className="h-16 animate-pulse rounded-xl bg-secondary" /></div></div>;
  if (!colab.ligado) return <NotFound />;
  return (
    <div data-testid="colab-pagina">
      <FeedHeader titulo="Colaborações" semMenu />
      <Pilulas<Aba> itens={ABAS} ativo={aba} onMudar={setAba} rotulo="Filtrar as colaborações" painelId="colab-painel" idPrefixo="colab-aba" testid="colab-abas" />
      <div id="colab-painel" role="tabpanel" aria-labelledby={`colab-aba-${aba}`}><Lista key={aba} aba={aba} /></div>
    </div>
  );
}
