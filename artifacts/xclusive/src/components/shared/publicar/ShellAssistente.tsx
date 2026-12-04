import { useEffect, useRef, type ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ChevronLeft, X } from 'lucide-react';
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { usarTelaCheia, usarVisualViewport } from './usarVisualViewport';

/**
 * CASCO do assistente de publicar: cabeçalho SEMPRE visível (voltar ou fechar, título e «Passo X de 3»), só o miolo faz scroll, rodapé SEMPRE visível com o botão principal.
 *  • Telemóvel (≤ 639 px de largura ou ≤ 520 px de altura, também na horizontal): ocupa a ÁREA VISÍVEL (visualViewport: altura e deslocamento), por isso o teclado virtual
 *    nunca esconde o cabeçalho nem o rodapé; fora do telemóvel é uma janela centrada de largura máxima 560 px e altura máxima 90dvh. Mesmo código nos dois.
 *  • Um único contentor com scroll (`min-h-0 overflow-y-auto overscroll-contain`): o fundo da página fica bloqueado (Radix) e o gesto não passa para a página.
 *  • O campo em edição é trazido para o meio do miolo quando o teclado abre ou o ecrã muda de tamanho.
 *  • O rodapé respeita a área segura do iPhone (`env(safe-area-inset-bottom)`).
 */
export interface PropsShell {
  aberto: boolean;
  aoPedirFecho: () => void;
  titulo: string;
  /** «Passo 2 de 3» (omitido nos fluxos de texto e enquete). */
  passoTexto?: string;
  passoAtual?: number; passosTotal?: number;
  /** Mostra o «X» (passo 1, fim do envio) em vez da seta de voltar; sem nenhum dos dois durante o envio. */
  esquerda: 'voltar' | 'fechar' | 'nenhum';
  aoVoltar: () => void;
  rodape: ReactNode;
  /** Aviso curto por cima do botão (o que falta para poder avançar). */
  aviso?: ReactNode;
  children: ReactNode;
}

export function ShellAssistente({ aberto, aoPedirFecho, titulo, passoTexto, passoAtual, passosTotal, esquerda, aoVoltar, rodape, aviso, children }: PropsShell) {
  const cheia = usarTelaCheia();
  const area = usarVisualViewport(aberto && cheia);
  const corpo = useRef<HTMLDivElement>(null);

  // Traz o campo em edição para o meio do miolo quando o teclado abre/fecha (a área visível muda de altura).
  useEffect(() => {
    const ativo = document.activeElement as HTMLElement | null;
    if (!ativo || !corpo.current?.contains(ativo) || !/^(INPUT|TEXTAREA)$/.test(ativo.tagName)) return;
    const t = window.setTimeout(() => ativo.scrollIntoView({ block: 'center', inline: 'nearest' }), 80);
    return () => window.clearTimeout(t);
  }, [area?.altura, area?.topo]);
  const aoFocar = (e: React.FocusEvent) => {
    const el = e.target as HTMLElement; if (!/^(INPUT|TEXTAREA)$/.test(el.tagName)) return;
    window.setTimeout(() => el.scrollIntoView({ block: 'center', inline: 'nearest' }), 320);   // o teclado demora ~250 ms a abrir
  };

  const estilo = cheia ? { top: area?.topo ?? 0, height: area ? area.altura : '100dvh', left: 0, right: 0 } : undefined;
  return (
    <Dialog open={aberto} onOpenChange={(v) => { if (!v) aoPedirFecho(); }}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          aria-describedby={undefined} data-testid="assistente-publicar" data-modo={cheia ? 'tela-cheia' : 'janela'} style={estilo}
          onOpenAutoFocus={(e) => e.preventDefault()}   // não abre o teclado sozinho
          className={cn(
            'fixed z-50 flex flex-col overflow-hidden bg-card text-foreground outline-none',
            cheia ? 'w-full' : 'left-1/2 top-1/2 w-[560px] max-w-[95vw] max-h-[90dvh] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border shadow-2xl',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none',
          )}
        >
          <header data-testid="assistente-cabecalho" className="shrink-0 border-b border-border bg-card">
            <div className="flex items-center gap-1 px-2 py-1">
              {esquerda === 'voltar' && (
                <button type="button" onClick={aoVoltar} data-testid="assistente-voltar" aria-label="Voltar ao passo anterior" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ChevronLeft className="h-6 w-6" aria-hidden="true" />
                </button>
              )}
              {esquerda === 'fechar' && (
                <button type="button" onClick={aoVoltar} data-testid="assistente-fechar" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <X className="h-5 w-5" aria-hidden="true" /><span className="sr-only">Fechar</span>
                </button>
              )}
              {esquerda === 'nenhum' && <span className="h-11 w-11 shrink-0" aria-hidden="true" />}
              <div className="min-w-0 flex-1 text-center">
                <DialogTitle className="truncate text-[15px] font-semibold leading-tight">{titulo}</DialogTitle>
                {passoTexto && <p className="text-xs leading-tight text-muted-foreground" data-testid="assistente-passo" aria-live="polite">{passoTexto}</p>}
              </div>
              <span className="h-11 w-11 shrink-0" aria-hidden="true" />
            </div>
            {passosTotal && passoAtual ? (
              <div className="flex gap-1 px-4 pb-2" aria-hidden="true">
                {Array.from({ length: passosTotal }, (_, i) => <span key={i} className={cn('h-1 flex-1 rounded-full', i < passoAtual ? 'bg-primary' : 'bg-border')} />)}
              </div>
            ) : null}
          </header>

          <div ref={corpo} onFocusCapture={aoFocar} data-testid="assistente-corpo" className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch]">
            {children}
          </div>

          <footer data-testid="assistente-rodape" className="shrink-0 border-t border-border bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {aviso && <p className="mb-2 text-center text-xs text-muted-foreground" role="status" data-testid="assistente-aviso">{aviso}</p>}
            {rodape}
          </footer>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}
