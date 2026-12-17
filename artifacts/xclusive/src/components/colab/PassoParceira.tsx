import { useState } from 'react';
import { Users } from 'lucide-react';
import { useGetCreatorStats, getGetCreatorStatsQueryKey } from '@workspace/api-client-react';
import { COLAB_OMISSAO } from '@/lib/colab';
import { EscolhaParceira, type ParceiraEscolhida } from './EscolhaParceira';
import { SeletorPercentagem } from './SeletorPercentagem';
import { ResumoDivisao } from './ResumoDivisao';

export interface ConviteEscolhido { parceira: ParceiraEscolhida | null; percentagem: number }

/**
 * Passo opcional «Convidar parceira» do assistente de publicação (só com o Colab ligado: o assistente nem o monta sem isso).
 * Mostra a procura, a percentagem, o resumo do que cada uma recebe e o aviso curto. As opções incompatíveis (exclusiva sem preço, enquete) ficam explicadas aqui e o
 * assistente desativa «Publicar» (exclusiva sem preço) e «Enquete» enquanto houver parceira escolhida.
 */
export function PassoParceira({ valor, onChange, exclusivo, preco, disabled = false }: { valor: ConviteEscolhido; onChange: (v: ConviteEscolhido) => void; exclusivo: boolean; preco: number | null; disabled?: boolean }) {
  const [aberto, setAberto] = useState(!!valor.parceira);
  const stats = useGetCreatorStats({ query: { queryKey: getGetCreatorStatsQueryKey(), enabled: aberto, staleTime: 5 * 60_000 } });
  const taxa = (stats.data as { taxaComissao?: number | null } | undefined)?.taxaComissao;
  const semPreco = exclusivo && !(preco && preco > 0);
  return (
    <section className="space-y-3 border-t border-border pt-3" data-testid="colab-passo" aria-labelledby="colab-passo-titulo">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10"><Users className="h-4 w-4 text-primary" aria-hidden="true" /></div>
          <div className="min-w-0"><h3 id="colab-passo-titulo" className="text-sm font-semibold">Convidar parceira (opcional)</h3><p className="text-xs text-muted-foreground">Partilha esta publicação e a receita com outra criadora.</p></div>
        </div>
        {!aberto && <button type="button" onClick={() => setAberto(true)} disabled={disabled} data-testid="colab-abrir" className="min-h-11 shrink-0 rounded-full border border-border px-4 text-sm font-semibold hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Convidar</button>}
      </div>
      {aberto && (
        <div className="space-y-3">
          <EscolhaParceira escolhida={valor.parceira} onEscolher={(p) => onChange({ ...valor, parceira: p })} disabled={disabled} />
          {valor.parceira && (
            <>
              <div className="space-y-1"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Percentagem de @{valor.parceira.username}</p>
                <SeletorPercentagem valor={valor.percentagem} onChange={(v) => onChange({ ...valor, percentagem: v })} nome={`@${valor.parceira.username}`} disabled={disabled} /></div>
              <ResumoDivisao pct={valor.percentagem} parceira={valor.parceira.username} quem="autora" preco={preco} taxa={taxa ?? null} />
              {semPreco && (
                <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="colab-aviso-sem-preco">
                  Numa colaboração, a publicação é gratuita ou tem preço de desbloqueio. «Só para subscritores» sem preço não é possível: define um preço ou desliga a opção exclusiva.
                </p>
              )}
              <p className="text-xs text-muted-foreground" data-testid="colab-aviso">A publicação só sai quando {`@${valor.parceira.username}`} aceitar (o convite expira em {COLAB_OMISSAO.validadeDias} dias). A divisão fica fixa depois de aceite. As subscrições não se dividem. Não há enquetes em colaboração.</p>
            </>
          )}
          <button type="button" onClick={() => { onChange({ parceira: null, percentagem: COLAB_OMISSAO.omissao }); setAberto(false); }} disabled={disabled} data-testid="colab-fechar" className="min-h-11 text-sm font-semibold text-muted-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Não convidar ninguém</button>
        </div>
      )}
    </section>
  );
}
