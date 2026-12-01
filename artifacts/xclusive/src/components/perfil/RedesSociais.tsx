import { REDES_SOCIAIS, urlSegura, type RedeId } from '@/lib/redesSociais';

export interface RedeSocialPublica { rede: RedeId | string; nome: string; url: string }

/** Botões das redes sociais da criadora no perfil: ícone + nome, abrem noutro separador (rel noopener noreferrer nofollow ugc). */
export function RedesSociais({ redes }: { redes?: RedeSocialPublica[] | null }) {
  const lista = (redes ?? []).filter((r) => urlSegura(r.url));
  if (lista.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-wrap gap-2" aria-label="Redes sociais" data-testid="perfil-redes">
      {lista.map((r) => {
        const def = REDES_SOCIAIS.find((d) => d.id === r.rede);
        const Icone = def?.Icone;
        return (
          <li key={r.rede}>
            <a href={r.url} target="_blank" rel="noopener noreferrer nofollow ugc" aria-label={`${r.nome} (abre noutro separador)`} data-testid={`rede-${r.rede}`}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {Icone && <Icone className="h-4 w-4 shrink-0" aria-hidden="true" />}
              <span>{r.nome}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
