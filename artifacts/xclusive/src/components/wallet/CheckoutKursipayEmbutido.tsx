import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ExternalLink } from 'lucide-react';
import { usarCamadaVoltar } from '@/components/mensagens/camadasHistorico';
import { MENSAGEM_RETORNO, ORIGENS_KURSIPAY } from '@/lib/iframeProprio';

/**
 * Checkout hospedado da kursiPay DENTRO de um cartão (modal com iframe). Ecrã inteiro abaixo de 640 px; cartão centrado acima.
 * O saldo NUNCA é creditado por nada que venha daqui: as mensagens do iframe só aceleram a consulta de estado (o servidor credita pelo webhook confirmado).
 * «Abrir noutra página» está sempre visível: não há forma de saber com certeza se o iframe foi bloqueado (X-Frame-Options/CSP da kursiPay). Passados 8 s sem sinal de carregamento
 * aparece também a dica «Não carrega? Abrir noutra página».
 *
 * Atributos do iframe (cada permissão é a mínima precisa):
 *  allow-scripts           o checkout é uma aplicação JavaScript.
 *  allow-same-origin       sem isto o checkout ficaria com origem «opaca» e perdia cookies/armazenamento próprios; o nosso retorno («Voltar à loja») também precisa da origem real para o postMessage de mesma origem.
 *                          (O conteúdo da kursiPay é de OUTRA origem: não ganha acesso à xclusive por isso.)
 *  allow-forms             o checkout submete formulários (cartão/telefone).
 *  allow-popups            abrir a app do banco/Multicaixa ou páginas de autenticação (3-D Secure) numa nova janela.
 *  allow-popups-to-escape-sandbox   essas janelas abrem sem a sandbox herdada, senão as páginas do banco ficam partidas.
 *  (sem allow-top-navigation: o checkout NÃO pode redirecionar a nossa janela; sem allow-modals/allow-downloads/allow-presentation)
 *  allow="payment"         a Payment Request API dentro do iframe.
 *  referrerPolicy="strict-origin-when-cross-origin"   a kursiPay só recebe a origem da xclusive, nunca o caminho nem a query.
 */
export const SANDBOX_CHECKOUT = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox';
export const TEMPO_DICA_MS = 8000;

interface Props {
  aberto: boolean;
  url: string;
  valor: string;
  /** Fecha o cartão SEM cancelar o pedido (o pedido fica pendente). */
  onFechar: () => void;
  /** Sinal (da kursiPay, validado pela origem, ou da nossa página de retorno): consultar já o estado. Nunca credita. */
  onSinal: () => void;
  /** A nossa página de retorno (mesma origem) avisou que o utilizador voltou à loja: fechar e consultar o estado. */
  onRetorno: () => void;
}

export function CheckoutKursipayEmbutido({ aberto, url, valor, onFechar, onSinal, onRetorno }: Props) {
  const [carregou, setCarregou] = useState(false);
  const [dica, setDica] = useState(false);
  const fecharRef = useRef(onFechar); fecharRef.current = onFechar;
  const sinalRef = useRef(onSinal); sinalRef.current = onSinal;
  const retornoRef = useRef(onRetorno); retornoRef.current = onRetorno;

  usarCamadaVoltar(aberto, () => fecharRef.current());

  useEffect(() => {
    if (!aberto) return;
    setCarregou(false); setDica(false);
    const t = window.setTimeout(() => setDica(true), TEMPO_DICA_MS);
    return () => window.clearTimeout(t);
  }, [aberto, url]);

  // Mensagens: só de origens conhecidas. Da kursiPay → acelerar a consulta; da nossa página de retorno (mesma origem) → fechar e consultar. Nunca creditam.
  useEffect(() => {
    if (!aberto) return;
    const ouvir = (e: MessageEvent) => {
      if (ORIGENS_KURSIPAY.includes(e.origin)) { sinalRef.current(); return; }
      if (e.origin === window.location.origin && (e.data as { tipo?: unknown } | null)?.tipo === MENSAGEM_RETORNO) retornoRef.current();
    };
    window.addEventListener('message', ouvir);
    return () => window.removeEventListener('message', ouvir);
  }, [aberto]);

  const abrirNoutra = (
    <a href={url} target="_blank" rel="noopener noreferrer" data-testid="embutido-noutra-pagina"
      className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl border border-border bg-secondary px-3 text-sm font-semibold hover:bg-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ExternalLink className="h-4 w-4" aria-hidden="true" />Abrir noutra página
    </a>
  );

  return (
    <Dialog open={aberto} onOpenChange={(o) => { if (!o) onFechar(); }}>
      <DialogContent data-testid="checkout-embutido"
        className="flex flex-col gap-0 overflow-hidden bg-card p-0 border-border max-sm:inset-0 max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none sm:h-[min(720px,calc(100dvh-2rem))] sm:max-h-none sm:max-w-[480px] sm:rounded-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-border py-2 pl-4 pr-14">
          <div className="min-w-0">
            <DialogTitle className="truncate text-base font-bold">Pagamento seguro</DialogTitle>
            <DialogDescription className="truncate text-xs">Carregar {valor} Kz. O saldo entra quando o pagamento for confirmado.</DialogDescription>
          </div>
          {abrirNoutra}
        </div>
        {dica && !carregou && (
          <p className="border-b border-border bg-secondary/60 px-4 py-2 text-sm" role="status" data-testid="embutido-dica">Não carrega? <a href={url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Abrir noutra página</a></p>
        )}
        <div className="relative min-h-0 flex-1 bg-background">
          {!carregou && (
            <div className="absolute inset-0 space-y-4 p-6" role="status" aria-live="polite" data-testid="embutido-esqueleto">
              <span className="sr-only">A carregar o pagamento…</span>
              <div className="h-8 w-2/3 animate-pulse rounded-lg bg-muted" />
              <div className="h-24 animate-pulse rounded-xl bg-muted" />
              <div className="h-12 animate-pulse rounded-xl bg-muted" />
              <div className="h-12 animate-pulse rounded-xl bg-muted" />
            </div>
          )}
          {aberto && (
            <iframe
              key={url}
              title="Pagamento kursiPay"
              src={url}
              sandbox={SANDBOX_CHECKOUT}
              allow="payment"
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => setCarregou(true)}
              data-testid="checkout-iframe"
              className="relative h-full w-full border-0 bg-white"
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
