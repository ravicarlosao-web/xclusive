import { dividirExemplo, kz } from '@/lib/colab';

/**
 * Resumo claro do que cada uma recebe, com um exemplo em Kz. A percentagem aplica-se ao LÍQUIDO (depois da comissão da plataforma) das vendas de desbloqueio e das gorjetas
 * desta publicação; as subscrições não se dividem. `taxa` só é conhecida para a autora (é a comissão dela que vale para a venda): sem ela o exemplo parte do líquido.
 */
export function ResumoDivisao({ pct, parceira, quem, preco, taxa }: { pct: number; parceira: string; quem: 'autora' | 'parceira'; preco?: number | null; taxa?: number | null }) {
  const base = preco && preco > 0 ? preco : 1000;
  const temComissao = typeof taxa === 'number';
  const d = dividirExemplo(base, pct, temComissao ? taxa : null);
  const nomeParceira = `@${parceira}`;
  return (
    <div className="space-y-1.5 rounded-xl border border-border bg-secondary/40 p-3 text-sm" data-testid="colab-resumo">
      <p className="font-semibold" data-testid="colab-resumo-divisao">
        {quem === 'autora' ? `${nomeParceira} fica com ${pct}% e tu ficas com ${100 - pct}%` : `Ficas com ${pct}% e a autora fica com ${100 - pct}%`}
        <span className="font-normal text-muted-foreground"> do valor líquido (depois da comissão da plataforma).</span>
      </p>
      <p className="text-muted-foreground" data-testid="colab-resumo-exemplo">
        {temComissao
          ? <>Exemplo: se alguém desbloquear por {kz(base)}, a plataforma retém {kz(d.comissao)}. Dos {kz(d.liquido)} restantes, {quem === 'autora' ? `${nomeParceira} recebe` : 'recebes'} {kz(d.parceira)} e {quem === 'autora' ? 'tu recebes' : 'a autora recebe'} {kz(d.autora)}.</>
          : <>Exemplo: por cada {kz(base)} líquidos, {quem === 'autora' ? `${nomeParceira} recebe` : 'recebes'} {kz(d.parceira)} e {quem === 'autora' ? 'tu recebes' : 'a autora recebe'} {kz(d.autora)}.</>}
      </p>
      <p className="text-xs text-muted-foreground">Vale para os desbloqueios e as gorjetas desta publicação. As subscrições não se dividem. Se sobrar um cêntimo no arredondamento, fica com a autora.</p>
    </div>
  );
}
