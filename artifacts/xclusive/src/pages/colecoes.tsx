import { useEffect } from 'react';
import { Link, useLocation } from 'wouter';
import { ArrowLeft } from 'lucide-react';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { ListasColecoes, type ListaId } from '@/components/colecoes/ListasColecoes';
import { BotaoTornarCriadorMovel } from '@/components/shared/BotaoTornarCriadorMovel';
import { Assinaturas } from '@/components/colecoes/Assinaturas';
import { Comprado } from '@/components/colecoes/Comprado';

const TITULOS: Record<ListaId, string> = { assinaturas: 'Assinaturas', comprado: 'Comprado' };

/**
 * Coleções: um hub de duas colunas (como as Mensagens: sem coluna lateral direita).
 *  lg+  : listas à esquerda (~320 px) e detalhe à direita; /colecoes redireciona para /colecoes/assinaturas.
 *  <lg  : /colecoes mostra só as listas; /colecoes/assinaturas e /colecoes/comprado mostram só o detalhe (seta de voltar às listas).
 */
export default function Colecoes() {
  const [location, setLocation] = useLocation();
  const largo = useMediaQuery('(min-width: 1024px)');
  const lista: ListaId | null = location.startsWith('/colecoes/comprado') ? 'comprado' : location.startsWith('/colecoes/assinaturas') ? 'assinaturas' : null;
  useEffect(() => { if (largo && lista === null) setLocation('/colecoes/assinaturas', { replace: true }); }, [largo, lista, setLocation]);
  useEffect(() => { document.title = lista ? `Coleções · ${TITULOS[lista]}` : 'Coleções'; }, [lista]);
  const voltarAtras = () => { if (window.history.length > 1) window.history.back(); else setLocation('/home'); };

  return (
    <div className="flex min-h-[calc(100dvh-60px)] md:min-h-[100dvh] flex-col bg-background lg:h-[100dvh] lg:flex-row" data-testid="colecoes-pagina">
      {(largo || lista === null) && <ListasColecoes ativa={lista} onVoltar={voltarAtras} />}
      {lista && (
        <section aria-labelledby="colecoes-titulo-id" data-testid="colecoes-detalhe" className="min-w-0 flex-1 lg:h-full lg:overflow-y-auto">
          <header className="@container sticky top-0 z-10 flex h-16 items-center gap-1 border-b border-border bg-background/95 px-2 backdrop-blur lg:px-4">
            <Link href="/colecoes" aria-label="Voltar às listas" data-testid="colecoes-voltar" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"><ArrowLeft className="h-5 w-5" aria-hidden="true" /></Link>
            {largo ? <h2 id="colecoes-titulo-id" className="px-2 text-lg font-bold lg:px-0" data-testid="colecoes-titulo">{TITULOS[lista]}</h2> : <h1 id="colecoes-titulo-id" className="px-2 text-lg font-bold" data-testid="colecoes-titulo">{TITULOS[lista]}</h1>}
            <div className="ml-auto shrink-0"><BotaoTornarCriadorMovel /></div>
          </header>
          <div className="pb-8 pt-3">{lista === 'comprado' ? <Comprado /> : <Assinaturas />}</div>
        </section>
      )}
    </div>
  );
}
