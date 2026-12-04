import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Alturas já medidas por publicação (fora do componente: sobrevivem a desmontar e a voltar de um perfil, e o scroll volta ao sítio certo). */
const alturas = new Map<number, number>();
const ALTURA_ESTIMADA = 560;
const MARGEM = '1500px 0px';

/**
 * Janela de renderização das publicações das páginas seguintes à primeira: só se monta o cartão (imagens e vídeos incluídos) quando está a
 * menos de ~2 ecrãs do ecrã visível; fora disso fica um espaço com a altura medida. Assim cada página nova NÃO descarrega de uma vez as fotos
 * e vídeos de 12 publicações que ainda não se veem (dados móveis caros), e a memória/DOM de listas longas não cresce com o nº de publicações.
 * O espaço é focável e lê-se «Publicação de @autor»: quem navega por teclado ou leitor de ecrã monta a publicação ao chegar lá.
 */
export function ItemFeed({ id, autor, janela, children }: { id: number; autor: string; janela: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [perto, setPerto] = useState(!janela);

  useEffect(() => {
    if (!janela) return;
    const el = ref.current; if (!el || typeof IntersectionObserver === 'undefined') { setPerto(true); return; }
    const io = new IntersectionObserver((es) => { for (const e of es) setPerto(e.isIntersecting); }, { rootMargin: MARGEM });
    io.observe(el);
    return () => io.disconnect();
  }, [janela]);

  // Mede a altura do cartão montado para o espaço ter o mesmo tamanho quando for desmontado.
  useEffect(() => {
    const el = ref.current; if (!el || !perto || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { const h = el.getBoundingClientRect().height; if (h > 0) alturas.set(id, h); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [perto, id]);

  if (!janela || perto) return <div ref={ref}>{children}</div>;
  return (
    <div
      ref={ref} role="group" tabIndex={0} aria-label={`Publicação de @${autor}`} data-testid="feed-item-ausente"
      style={{ height: alturas.get(id) ?? ALTURA_ESTIMADA }} onFocus={() => setPerto(true)}
    />
  );
}
