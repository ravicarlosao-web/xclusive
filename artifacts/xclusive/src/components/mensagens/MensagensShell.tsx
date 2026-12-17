import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { ChevronDown, Edit } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { useConversas } from '@/hooks/useConversas';
import { formatDistanceToNow } from 'date-fns';
import { pt } from 'date-fns/locale';
import { ConversaPainel } from './ConversaPainel';
import { NovaMensagemDialog } from './NovaMensagemDialog';
import { SeccaoPrioritarias, usePendentesPrioritarias } from './SeccaoPrioritarias';
import { BotaoTornarCriadorMovel } from '@/components/shared/BotaoTornarCriadorMovel';
import { CONSULTA_COMPACTO, marcarVeioDaLista } from './camadasHistorico';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { usarVisualViewport } from '@/components/shared/publicar/usarVisualViewport';

import { textoErroCarregar } from '@/lib/textoErro';
import { Button } from '@/components/ui/button';
function formatTime(dateStr: string) {
  try {
    return formatDistanceToNow(new Date(dateStr), { addSuffix: false, locale: pt });
  } catch {
    return '';
  }
}

/** Texto da última mensagem na lista (a gorjeta mostra quem enviou e o valor; nunca o texto opcional). */
function previsualizacao(m: { retirada?: boolean; tipo: string; conteudo?: string | null; autorId: number; gorjeta?: { valor: number } }, meuId?: number): string {
  if (m.retirada) return 'Mensagem removida pela moderação';
  if (m.tipo === 'gorjeta') return `${m.autorId === meuId ? 'Enviaste' : 'Recebeste'} uma gorjeta${m.gorjeta ? ` de ${m.gorjeta.valor.toLocaleString('pt-PT')} Kz` : ''}`;
  return m.conteudo ?? (m.tipo === 'imagem' ? 'Imagem' : 'Áudio');
}

// Scroll da lista guardado ao sair de /mensagens para /mensagens/:id (cada rota monta de novo), reposto ao voltar.
let scrollListaGuardado = 0;

/**
 * Mensagens: em md+ vista dividida permanente (lista à esquerda, conversa à direita); em < md o padrão anterior
 * (lista em ecrã inteiro; conversa em ecrã inteiro com botão de voltar). Cada painel tem o seu scroll.
 */
export function MensagensShell({ convId }: { convId: number }) {
  const { user } = useAuth();
  // Cabeça (20 mais recentes, com poll de 30 s) + páginas extra de «Carregar mais» (que o poll não apaga nem faz saltar)
  const { conversas: conversations, isLoading, isError, erro, refazer, podeMais, aCarregarMais, erroMais, carregarMais, chegouAoFim } = useConversas({ poll: true });
  const pendentesPrior = usePendentesPrioritarias((conversations ?? []).slice(0, 5).map((c) => `${c.id}:${c.ultimaMensagem?.id ?? ''}`).join(','));   // PR 22
  const [aviso, setAviso] = useState('');
  const [focarId, setFocarId] = useState<number | null>(null);
  const [novaAberta, setNovaAberta] = useState(false);
  const listaRef = useRef<HTMLDivElement>(null);
  const aberta = convId > 0;
  // Telemóvel (largura < 768 px ou horizontal baixo): a conversa ocupa EXATAMENTE a área visível (visualViewport: altura e deslocamento do teclado) por cima da barra de baixo
  const compacto = useMediaQuery(CONSULTA_COMPACTO);
  const telaCheia = aberta && compacto;
  const area = usarVisualViewport(telaCheia);
  useEffect(() => {
    if (!telaCheia) return;
    const html = document.documentElement, antes = html.style.overflow;
    html.style.overflow = 'hidden';   // a página por baixo não rola (nem desloca) com o teclado aberto
    return () => { html.style.overflow = antes; };
  }, [telaCheia]);

  useLayoutEffect(() => {
    const el = listaRef.current;
    if (el) el.scrollTop = scrollListaGuardado;
  }, [isLoading]);
  useEffect(() => {
    const el = listaRef.current;
    return () => { if (el) scrollListaGuardado = el.scrollTop; };
  }, []);

  const aoCarregarMais = async () => {
    const antes = conversations?.length ?? 0;
    const primeira = await carregarMais();
    if (primeira !== null) { setFocarId(primeira); setAviso(`Foram carregadas mais conversas (a partir da posição ${antes + 1}).`); }
  };
  // Âncora de leitura: a primeira conversa visível e a sua distância ao topo. Quando a lista muda por cima (uma conversa com mensagem nova sobe ao
  // topo no poll de 30 s) repõe-se essa distância, para a pessoa que está a ler mais abaixo não ver a lista saltar. No topo não se compensa.
  const ancora = useRef<{ id: number; topo: number } | null>(null);
  const medirAncora = () => {
    const el = listaRef.current; if (!el) return;
    const topoCaixa = el.getBoundingClientRect().top;
    for (const a of Array.from(el.querySelectorAll<HTMLAnchorElement>('a[data-conversa]'))) {
      const r = a.getBoundingClientRect();
      if (r.bottom > topoCaixa + 1) { ancora.current = { id: Number(a.getAttribute('href')?.split('/').pop()), topo: r.top - topoCaixa }; return; }
    }
    ancora.current = null;
  };
  useLayoutEffect(() => {
    const el = listaRef.current, a = ancora.current;
    if (el && a && el.scrollTop > 4) {
      const n = el.querySelector<HTMLAnchorElement>(`a[data-conversa][href$="/mensagens/${a.id}"]`);
      if (n) { const dif = (n.getBoundingClientRect().top - el.getBoundingClientRect().top) - a.topo; if (Math.abs(dif) >= 1) el.scrollTop += dif; }
    }
    medirAncora();
  }, [conversations]);
  // Depois de carregar, o foco vai para a primeira conversa nova (o botão desloca-se para baixo ou desaparece)
  useEffect(() => {
    if (focarId === null) return;
    const el = listaRef.current?.querySelector<HTMLAnchorElement>(`a[data-conversa][href$="/mensagens/${focarId}"]`);
    if (el) { el.focus(); setFocarId(null); }
  }, [focarId, conversations]);

  // Setas ↑/↓ movem o foco entre as conversas
  const aoTeclar = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const itens = Array.from(e.currentTarget.querySelectorAll<HTMLAnchorElement>('a[data-conversa]'));
    const i = itens.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    const prox = itens[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (prox) { e.preventDefault(); prox.focus(); }
  };

  return (
    <div className="h-[calc(100dvh-60px)] md:h-[100dvh] flex flex-col md:flex-row bg-background" data-testid="mensagens-shell">
      {/* Lista (em < md some quando há conversa aberta) */}
      <aside aria-label="Conversas" data-testid="mensagens-lista"
        className={`${aberta ? (compacto ? 'hidden' : 'hidden md:flex') : 'flex'} w-full md:w-[280px] lg:w-[340px] xl:w-[380px] 2xl:w-[400px] shrink-0 flex-col h-full border-r border-border bg-card`}>
        <div className="@container flex h-16 shrink-0 items-center justify-between px-4 border-b border-border">
          <h1 className="flex min-w-0 items-center gap-1 text-lg font-bold">
            <span className="truncate">{user?.username}</span>
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
          </h1>
          <div className="flex shrink-0 items-center gap-1"><BotaoTornarCriadorMovel />
          <button type="button" onClick={() => setNovaAberta(true)} aria-label="Nova mensagem" data-testid="mensagens-nova"
            className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Edit className="h-6 w-6" aria-hidden="true" />
          </button></div>
        </div>
        <div className="shrink-0 p-4 border-b border-border">
          <Input placeholder="Pesquisar..." aria-label="Pesquisar conversas" className="min-h-[44px] bg-secondary border-none" />
        </div>
        <div ref={listaRef} onKeyDown={aoTeclar} onScroll={medirAncora} data-testid="mensagens-lista-scroll" className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar">
          {isLoading && <div className="p-6 text-center text-sm text-muted-foreground">A carregar…</div>}
          {isError && (
            <div role="alert" className="p-6 text-center text-sm text-muted-foreground" data-testid="conversas-erro">
              <p>Não foi possível carregar as conversas.</p>
              <p className="mb-3 mt-1 text-xs">{textoErroCarregar(erro)}</p>
              <Button variant="outline" className="min-h-11" onClick={refazer} data-testid="conversas-tentar">Tentar novamente</Button>
            </div>
          )}
          {!isLoading && !isError && (conversations?.length ?? 0) === 0 && <div className="p-6 text-center text-sm text-muted-foreground">Ainda não tens conversas.</div>}
          {/* PR 22: prioritárias por responder, primeiro (só criadora verificada, com o interruptor ligado e com pendentes) */}
          <SeccaoPrioritarias pendentes={pendentesPrior.pendentes} convAberta={convId} aoAbrir={marcarVeioDaLista} />
          {conversations?.filter((c) => !pendentesPrior.ids.has(c.id)).map((conv) => {
            const partner = conv.participantes.find((p) => p.username !== user?.username) ?? conv.participantes[0];
            const lastMsg = conv.ultimaMensagem;
            const unread = conv.totalNaoLidas ?? 0;
            const ativa = conv.id === convId;
            const nome = partner?.nomeExibicao ?? partner?.username ?? 'Utilizador';
            return (
              <Link key={conv.id} href={`/mensagens/${conv.id}`} onClick={marcarVeioDaLista} data-conversa="" data-testid="conversa-item" aria-current={ativa ? 'page' : undefined}
                aria-label={unread > 0 ? `${nome}, ${unread} por ler` : nome}
                className={`flex min-h-[72px] items-center gap-3 p-4 transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${ativa ? 'bg-secondary' : ''}`}>
                <Avatar className="h-14 w-14 shrink-0 border border-border">
                  <AvatarImage src={partner?.avatarUrl ?? ''} />
                  <AvatarFallback>{nome[0]?.toUpperCase()}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={`min-w-0 truncate text-sm ${unread > 0 ? 'font-bold' : 'font-semibold'}`}>{nome}</span>
                    {lastMsg && <span className="hidden shrink-0 text-xs text-muted-foreground lg:inline">{formatTime(lastMsg.criadoEm)}</span>}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <p className={`truncate text-sm ${unread > 0 ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>
                      {lastMsg ? previsualizacao(lastMsg, user?.id) : 'Sem mensagens'}
                    </p>
                    {unread > 0 && <span aria-hidden="true" className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-white">{unread}</span>}
                  </div>
                </div>
              </Link>
            );
          })}
          {!isLoading && !isError && (conversations?.length ?? 0) > 0 && (podeMais || chegouAoFim) && (
            <div className="p-3 text-center" data-testid="conversas-mais-area">
              {erroMais && <p role="alert" className="pb-2 text-sm text-muted-foreground">Não foi possível carregar mais conversas.</p>}
              {podeMais ? (
                <button type="button" onClick={() => void aoCarregarMais()} disabled={aCarregarMais} aria-busy={aCarregarMais} data-testid="conversas-carregar-mais"
                  className="min-h-[44px] rounded-full border border-border px-5 py-2 text-sm font-semibold transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
                  {aCarregarMais ? 'A carregar…' : erroMais ? 'Tentar novamente' : 'Carregar mais conversas'}
                </button>
              ) : (
                <p className="py-2 text-sm text-muted-foreground" data-testid="conversas-fim">Não há mais conversas.</p>
              )}
            </div>
          )}
          <div role="status" aria-live="polite" className="sr-only" data-testid="conversas-aviso">{aviso}</div>
        </div>
      </aside>

      {/* Painel da direita: conversa, ou o estado vazio (só em md+) */}
      {aberta ? (
        <div data-testid="mensagens-painel" data-modo={telaCheia ? 'tela-cheia' : 'painel'}
          className={telaCheia ? 'fixed inset-x-0 z-50 bg-background' : 'flex-1 min-w-0 md:h-full'}
          style={telaCheia ? { top: area?.topo ?? 0, height: area ? area.altura : '100dvh' } : undefined}>
          {telaCheia && <style>{'nav.md\\:hidden{display:none !important}'}</style>}
          <ConversaPainel key={convId} convId={convId} />
        </div>
      ) : (
        <div className="hidden md:flex flex-1 min-w-0 flex-col items-center justify-center p-8 text-center" data-testid="mensagens-vazio">
          <div className="mb-4 flex h-24 w-24 items-center justify-center rounded-full border-2 border-primary">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-12 w-12 text-primary" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
          </div>
          <h2 className="mb-2 text-xl font-bold">As tuas mensagens</h2>
          <p className="mb-6 text-sm text-muted-foreground">Envia fotos e mensagens privadas para um amigo ou grupo.</p>
          <button type="button" onClick={() => setNovaAberta(true)} data-testid="mensagens-enviar"
            className="min-h-[44px] rounded-full bg-primary px-6 py-2 text-sm font-bold text-white transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Enviar Mensagem
          </button>
        </div>
      )}

      <NovaMensagemDialog open={novaAberta} onClose={() => setNovaAberta(false)} conversas={conversations ?? []} />
    </div>
  );
}
