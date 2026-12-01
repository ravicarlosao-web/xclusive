import { REDES_SOCIAIS, urlSegura, type RedeId } from '@/lib/redesSociais';

export interface RedeSocialPublica { rede: RedeId | string; nome: string; url: string }

/** Cor da marca do emblema e do ícone (só apresentação). Snapchat: amarelo da marca com o ícone a preto (é o logótipo da rede, não cor da interface). */
const MARCA: Record<string, { fundo: string; icone: string }> = {
  youtube: { fundo: '#FF0000', icone: '#FFFFFF' },
  tiktok: { fundo: '#000000', icone: '#FFFFFF' },
  instagram: { fundo: '#E1306C', icone: '#FFFFFF' },
  x: { fundo: '#000000', icone: '#FFFFFF' },
  snapchat: { fundo: '#FFFC00', icone: '#000000' },
};

/** Redes sociais da criadora no perfil: «pílulas» compactas (emblema redondo com a cor da marca + nome), abrem noutro separador (rel noopener noreferrer nofollow ugc). */
export function RedesSociais({ redes }: { redes?: RedeSocialPublica[] | null }) {
  const lista = (redes ?? []).filter((r) => urlSegura(r.url));
  if (lista.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-wrap gap-2" aria-label="Redes sociais" data-testid="perfil-redes">
      {lista.map((r) => {
        const def = REDES_SOCIAIS.find((d) => d.id === r.rede);
        const Icone = def?.Icone;
        const marca = MARCA[r.rede] ?? { fundo: 'hsl(var(--foreground))', icone: 'hsl(var(--background))' };
        return (
          <li key={r.rede}>
            <a href={r.url} target="_blank" rel="noopener noreferrer nofollow ugc" aria-label={`${r.nome} (abre noutro separador)`} data-testid={`rede-${r.rede}`}
              className="inline-flex h-9 items-center gap-2 rounded-full bg-secondary py-0 pl-1.5 pr-3.5 text-sm font-medium text-foreground transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              {Icone && <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full ring-1 ring-border" style={{ backgroundColor: marca.fundo, color: marca.icone }} aria-hidden="true" data-testid={`rede-emblema-${r.rede}`}><Icone className="h-3.5 w-3.5" /></span>}
              <span>{r.nome}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
