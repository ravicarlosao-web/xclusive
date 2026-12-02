import { useEffect } from 'react';
import { useLocation } from 'wouter';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/contexts/AuthContext';
import { ColunaDescobrir } from '@/components/feed/ColunaDescobrir';
import { Assinaturas } from '@/components/colecoes/Assinaturas';
import { Comprado } from '@/components/colecoes/Comprado';

/** Coleções (só leitura): /colecoes → /colecoes/assinaturas · /colecoes/comprado. Cada separador é uma rota. */
export default function Colecoes() {
  const [location, setLocation] = useLocation();
  const { isMockMode } = useAuth();
  const separador = location.startsWith('/colecoes/comprado') ? 'comprado' : 'assinaturas';
  useEffect(() => { if (location === '/colecoes' || location === '/colecoes/') setLocation('/colecoes/assinaturas', { replace: true }); }, [location, setLocation]);
  useEffect(() => { document.title = separador === 'comprado' ? 'Coleções · Comprado' : 'Coleções · Assinaturas'; }, [separador]);

  return (
    // Mesmo contentor e mesma coluna central do Início, Explorar e Notificações (+ a coluna direita de descoberta em lg+)
    <div className="flex justify-center w-full max-w-screen-xl mx-auto gap-12 px-0 sm:px-4 md:pr-1.5">
    <div className="w-full min-w-0 max-w-[640px] shrink sm:border-x sm:border-border min-h-[100dvh]" data-testid="colecoes-pagina">
      <Tabs value={separador} onValueChange={(v) => setLocation(`/colecoes/${v}`)}>
      <header className="sticky top-0 z-10 border-b border-border bg-background/95 px-4 pt-4 backdrop-blur">
        <h1 className="text-xl font-bold">Coleções</h1>
        <div className="mt-2">
          <TabsList aria-label="Coleções" className="grid h-auto w-full grid-cols-2 gap-0 rounded-none bg-transparent p-0">
            {[['assinaturas', 'Assinaturas'], ['comprado', 'Comprado']].map(([v, r]) => (
              <TabsTrigger key={v} value={v} data-testid={`separador-${v}`}
                className="min-h-[44px] rounded-none border-b-2 border-transparent bg-transparent px-2 py-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none focus-visible:ring-2 focus-visible:ring-ring">{r}</TabsTrigger>
            ))}
          </TabsList>
        </div>
      </header>
      <TabsContent value="assinaturas" className="pb-8 pt-3 focus-visible:outline-none"><Assinaturas /></TabsContent>
      <TabsContent value="comprado" className="pb-8 pt-3 focus-visible:outline-none"><Comprado /></TabsContent>
      </Tabs>
    </div>
    <ColunaDescobrir semDados={isMockMode} />
    </div>
  );
}
