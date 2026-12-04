import { useEffect, useState } from 'react';

/**
 * ÁREA VISÍVEL REAL do ecrã. No telemóvel o teclado virtual NÃO encolhe o `100dvh`: no iPhone o Safari desloca a janela visual (`offsetTop`) e no Chrome do Android
 * só a janela visual diminui. Por isso o assistente de publicar mede `window.visualViewport` (altura e deslocamento) e ocupa exatamente essa área: o cabeçalho fica
 * no topo do que se vê e o rodapé com o botão principal logo acima do teclado, nunca por baixo dele.
 * Sem `visualViewport` (navegadores muito antigos) devolve null e o casco usa `100dvh`.
 */
export interface AreaVisivel { altura: number; topo: number; tecladoAberto: boolean }

export function usarVisualViewport(ativo: boolean): AreaVisivel | null {
  const [area, setArea] = useState<AreaVisivel | null>(null);
  useEffect(() => {
    if (!ativo || typeof window === 'undefined' || !window.visualViewport) { setArea(null); return; }
    const vv = window.visualViewport; let raf = 0;
    const medir = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setArea({ altura: Math.round(vv.height), topo: Math.round(vv.offsetTop), tecladoAberto: window.innerHeight - vv.height > 120 }));
    };
    medir(); vv.addEventListener('resize', medir); vv.addEventListener('scroll', medir);
    return () => { cancelAnimationFrame(raf); vv.removeEventListener('resize', medir); vv.removeEventListener('scroll', medir); };
  }, [ativo]);
  return area;
}

/** Ecrã inteiro (telemóvel, também na horizontal) ou janela centrada (computador). Uma só implementação, duas apresentações. */
export function usarTelaCheia(): boolean {
  const consulta = '(max-width: 639px), (max-height: 520px)';
  const [cheia, setCheia] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(consulta).matches);
  useEffect(() => {
    const m = window.matchMedia?.(consulta); if (!m) return;
    const f = () => setCheia(m.matches); f(); m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return cheia;
}
