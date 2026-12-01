import { useRef, useState } from 'react';
import { Link } from 'wouter';
import { Lock, Play } from 'lucide-react';
import { useGetDestaquesDoPerfil, type DestaquePublico } from '@workspace/api-client-react';

/** Capa do cartão: preenche o quadrado. Bloqueada (sem URL) = célula neutra com cadeado, igual à da grelha de Mídia. */
function CapaCartao({ d }: { d: DestaquePublico }) {
  const [falhou, setFalhou] = useState(false);
  const { capa } = d;
  const bloqueada = capa.bloqueada || !capa.url;
  return (
    <span className="absolute inset-0 flex items-center justify-center bg-secondary text-muted-foreground" data-testid={bloqueada ? 'destaque-capa-bloqueada' : 'destaque-capa'}>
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
      <ul ref={lista} onKeyDown={aoTeclar} className="-mx-4 flex snap-x snap-mandatory gap-2.5 overflow-x-auto scroll-px-4 px-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {destaques.map((d) => (
          <li key={d.id} className="shrink-0 snap-start">
            <Link href={`/perfil/${username}/destaques/${d.id}`} aria-label={`Destaque ${d.titulo}, ${d.totalItens} ${d.totalItens === 1 ? 'publicação' : 'publicações'}${d.capa.bloqueada ? ', conteúdo exclusivo' : ''}`}
              className="group relative block h-[104px] w-[104px] overflow-hidden rounded-xl bg-secondary transition-[filter] hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:h-[148px] sm:w-[148px]" data-testid={`destaque-${d.id}`}>
              <CapaCartao d={d} />
              <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent" aria-hidden="true" />
              <span className="pointer-events-none absolute inset-x-2.5 bottom-2 truncate text-left text-xs font-semibold text-white sm:text-sm" aria-hidden="true">{d.titulo}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
