import { useEffect } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { MENSAGEM_RETORNO } from '@/lib/iframeProprio';

/**
 * Página de retorno do pagamento («Voltar à loja» do checkout da kursiPay).
 *  • Dentro do cartão da xclusive (iframe): estado mínimo, sem barra lateral nem navegação, e avisa o pai (mesma origem) para fechar o cartão e consultar o estado.
 *  • Noutra janela ou separador (fallback «Abrir noutra página»): a mesma mensagem, com a ligação para a carteira.
 * Não credita nem confirma nada: o saldo só entra quando o servidor recebe o webhook confirmado.
 */
export default function PagamentoRetorno({ embutido = false }: { embutido?: boolean }) {
  useEffect(() => {
    if (!embutido) return;
    try { window.parent.postMessage({ tipo: MENSAGEM_RETORNO }, window.location.origin); } catch { /* sem pai acessível: o pai continua a consultar o estado */ }
  }, [embutido]);

  return (
    <main className="min-h-[100dvh] bg-background text-foreground flex items-center justify-center p-6" data-testid={embutido ? 'retorno-embutido' : 'retorno-pagina'}>
      <div className="flex max-w-sm flex-col items-center text-center">
        <CheckCircle2 className="mb-4 h-14 w-14 text-green-600 dark:text-green-400" aria-hidden="true" />
        <h1 className="mb-2 text-2xl font-bold">Pagamento recebido</h1>
        {embutido ? (
          <p className="text-muted-foreground" data-testid="retorno-texto">Podes fechar esta janela.</p>
        ) : (
          <>
            <p className="mb-6 text-muted-foreground" data-testid="retorno-texto">O saldo é creditado automaticamente assim que o pagamento for confirmado.</p>
            <a href="/carteira" className="inline-flex h-12 items-center justify-center rounded-xl bg-primary px-6 font-bold text-primary-foreground hover:bg-primary/90" data-testid="retorno-carteira">Ir para a carteira</a>
          </>
        )}
      </div>
    </main>
  );
}
