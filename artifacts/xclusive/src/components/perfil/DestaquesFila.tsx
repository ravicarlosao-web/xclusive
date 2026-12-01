import { useRef, useState } from 'react';
import { Link } from 'wouter';
import { Lock, Play } from 'lucide-react';
import { useGetDestaquesDoPerfil, type DestaquePublico } from '@workspace/api-client-react';

/** Capa redonda: bloqueada (sem URL) = círculo neutro com cadeado, igual à célula da grelha de Mídia. */
function CapaRedonda({ d }: { d: DestaquePublico }) {
  const [falhou, setFalhou] = useState(false);
  const { capa } = d;
  const bloqueada = capa.bloqueada || !capa.url;
  return (
    <span className="relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-border bg-secondary text-muted-foreground ring-offset-2 ring-offset-background sm:h-[72px] sm:w-[72px]" data-testid={bloqueada ? 'destaque-capa-bloqueada' : 'destaque-capa'}>
      {bloqueada ? <Lock className="h-6 w-6" aria-hidden="true" />
        : falhou ? <Play className="h-6 w-6" aria-hidden="true" />
        : capa.tipo === 'video' ? <video src={`${capa.url}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" onError={() => setFalhou(true)} />
        : <img src={capa.url ?? ''} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" onError={() => setFalhou(true)} />}
    </span>
  );
}

/** Fila horizontal de destaques da criadora (por baixo dos botões das redes sociais). Sem destaques, não aparece. Setas ←/→, Início e Fim movem o foco. */
export function DestaquesFila({ username }: { username: string }) {
  const { data } = useGetDestaquesDoPerfil(username, { query: { queryKey: ['/api/users', username, 'destaques'], retry: false, staleTime: 30_000 } });
  const lista = useRef<HTMLUListElement>(null);
  const destaques = data?.destaques ?? [];
  if (destaques.length === 0) return null;

  function aoTeclar(e: React.KeyboardEvent<HTMLUListElement>) {
    const ligacoes = Array.from(lista.current?.querySelectorAll<HTMLAnchorElement>('a') ?? []);
    const i = ligacoes.findIndex((a) => a === document.activeElement);
    if (i < 0) return;
    const alvo = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? ligacoes.length - 1 : null;
    if (alvo === null) return;
    e.preventDefault();
    ligacoes[Math.max(0, Math.min(ligacoes.length - 1, alvo))]?.focus();
  }

  return (
    <nav aria-label="Destaques" className="mt-4" data-testid="perfil-destaques">
      <ul ref={lista} onKeyDown={aoTeclar} className="-mx-4 flex gap-4 overflow-x-auto px-4 pb-2 [scrollbar-width:thin]">
        {destaques.map((d) => (
          <li key={d.id} className="shrink-0">
            <Link href={`/perfil/${username}/destaques/${d.id}`} aria-label={`Destaque ${d.titulo}, ${d.totalItens} ${d.totalItens === 1 ? 'publicação' : 'publicações'}${d.capa.bloqueada ? ', conteúdo exclusivo' : ''}`}
              className="flex w-[76px] flex-col items-center gap-1.5 rounded-lg p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-[88px]" data-testid={`destaque-${d.id}`}>
              <CapaRedonda d={d} />
              <span className="w-full truncate text-center text-xs font-medium text-foreground" aria-hidden="true">{d.titulo}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
