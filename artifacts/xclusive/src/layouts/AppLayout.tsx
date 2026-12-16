import { Link, useLocation } from 'wouter';
import { useAuth } from '@/contexts/AuthContext';
import { Home, Compass, Mail, Heart, PlusSquare, BarChart, Menu, LogOut, Settings, User as UserIcon, Sparkles, Plus, Radio, Sun, Moon, Library } from 'lucide-react';
import { useTema } from '@/hooks/useTema';
import { useDesktop } from '@/hooks/useDesktop';
import { useScrollCentro } from '@/hooks/useScrollCentro';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { ReactNode, useState } from 'react';
import { CreatePostModal } from '@/components/shared/CreatePostModal';
import { TopUpModal } from '@/components/wallet/TopUpModal';
import { usePedidoCriadoraEmAnalise } from '@/hooks/usePedidoCriadoraEmAnalise';
import { MenuMaisMovel } from '@/components/layout/MenuMaisMovel';
import { Mais18Card } from '@/components/shared/Mais18';
import { RodapeLegal } from '@/components/shared/RodapeLegal';
import { InstalarAppItem } from '@/components/shared/PwaAvisos';
import { useGetUnreadConversationsCount, getGetUnreadConversationsCountQueryKey, useGetUnreadNotificationsCount } from '@workspace/api-client-react';

import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { GRUPO_KZ } from '@/lib/formatarKz';
// Rotas em que a página faz scroll no documento (o rodapé fica no fim). As de altura fixa / ecrã inteiro ficam de fora.
// O /home saiu da lista (o feed tem o seu próprio desenho): o rodapé legal está nas Definições, em "Mais" → Definições.
const ROTAS_COM_RODAPE = ['/perfil/', '/definicoes', '/carteira'];

export function AppLayout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { user, logout, saldo, isMockMode } = useAuth();
  const { noturno, alternar: alternarTema } = useTema();
  const [createPostOpen, setCreatePostOpen] = useState(false);
  const [topUpOpen, setTopUpOpen] = useState(false);

  const queryEnabled = !!user && !isMockMode;
  const pedidoEmAnalise = usePedidoCriadoraEmAnalise();   // pedido para ser criadora em análise: o item passa a levar ao estado do pedido

  // Badge das mensagens: contagem do servidor (todas as conversas, não só as 20 carregadas na lista). Mesmo critério da lista: só as recebidas por mim.
  const { data: unreadConversas } = useGetUnreadConversationsCount({
    query: { queryKey: getGetUnreadConversationsCountQueryKey(), enabled: queryEnabled, refetchInterval: 30_000 },
  });
  const { data: unreadNotifs } = useGetUnreadNotificationsCount({
    query: { queryKey: ['unreadNotifs'], enabled: queryEnabled, refetchInterval: 30_000 },
  });

  const unreadMessageCount = unreadConversas?.count ?? 0;
  const msgBadge = unreadMessageCount > 0 ? unreadMessageCount : undefined;
  const notifBadge = (unreadNotifs?.count ?? 0) > 0 ? unreadNotifs!.count : undefined;

  const navItems = [
    { name: 'Início', path: '/home', icon: Home },
    { name: 'Explorar', path: '/explorar', icon: Compass },
    { name: 'Mensagens', path: '/mensagens', icon: Mail, badge: msgBadge },
    { name: 'Notificações', path: '/notificacoes', icon: Heart, badge: notifBadge },
    // Coleções: qualquer conta com sessão (a administração usa o painel próprio)
    ...(user && !['admin', 'superadmin'].includes(String((user as { role?: string }).role ?? '')) ? [{ name: 'Coleções', path: '/colecoes', icon: Library, badge: undefined as number | undefined }] : []),
  ];

  const criadora = user?.tipoConta === 'criador';
  const comRodape = ROTAS_COM_RODAPE.some((r) => (r.endsWith('/') ? location.startsWith(r) : location === r || location.startsWith(r + '/')));
  // No perfil (duas colunas) em md+, o rodapé legal vai no fim da coluna central, que é quem faz scroll
  const desktop = useDesktop();
  const rodapeNoCentro = desktop && location.startsWith('/perfil/');
  useScrollCentro(location);
  const isLiveWatching = location.startsWith('/live/') && !location.startsWith('/live-publish-test');

  return (
    <div className="min-h-[100dvh] md:h-[100dvh] md:overflow-hidden bg-background text-foreground flex">
      {/* Desktop & Tablet Sidebar */}
      <aside className="menu-lateral hidden md:flex flex-col fixed left-0 top-0 bottom-0 z-50 w-[5rem] lg:w-[245px] border-r border-border bg-card transition-all duration-300" data-testid="menu-lateral">
        <div className="shrink-0 px-4 lg:px-6 py-[var(--sb-logo-py)] mb-[var(--sb-logo-mb)]">
          <Link href="/home" aria-label="Xclusive, início" className="flex min-h-11 min-w-11 items-center group">
            {/* Dois logos trocados por tema: o escuro (palavra branca, com brilho) só no noturno; o claro (palavra escura) só no diurno */}
            <img
              src="/logo.png"
              alt="Xclusive"
              className="hidden lg:dark:block h-7 w-auto object-contain drop-shadow-[0_0_15px_rgba(255,59,92,0.35)] group-hover:scale-105 transition-transform"
            />
            <img
              src="/logo-claro.png"
              alt="Xclusive"
              className="hidden lg:block lg:dark:hidden h-7 w-auto object-contain group-hover:scale-105 transition-transform"
            />
            <div className="lg:hidden h-8 w-8 shrink-0 overflow-hidden flex items-center justify-start">
              <img
                src="/logo.png"
                alt="Xclusive"
                className="hidden dark:block h-8 max-w-none object-contain drop-shadow-[0_0_15px_rgba(255,59,92,0.35)] group-hover:scale-105 transition-transform"
              />
              <img
                src="/logo-claro.png"
                alt="Xclusive"
                className="dark:hidden h-8 max-w-none object-contain group-hover:scale-105 transition-transform"
              />
            </div>
          </Link>
        </div>

        <nav className="flex-1 flex flex-col gap-[var(--sb-gap)] px-3 lg:px-4 [@media(min-height:900px)]:[&_svg]:h-7 [@media(min-height:900px)]:[&_svg]:w-7">
          {navItems.map((item) => {
            const isActive = location.startsWith(item.path);
            return (
              <Link key={item.path} href={item.path} aria-label={item.badge ? `${item.name} (${item.badge})` : item.name}>
                <div className={cn(
                  "flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 cursor-pointer group hover:bg-secondary",
                  isActive ? "text-primary font-semibold" : "text-foreground"
                )}>
                  <div className="relative">
                    <item.icon className={cn("w-6 h-6", isActive ? "stroke-[2.5px]" : "stroke-[1.5px] group-hover:scale-110 transition-transform")} />
                    {item.badge && (
                      <span className="absolute -top-1.5 -right-1.5 bg-primary text-white text-[10px] font-bold px-1.5 min-w-[18px] h-[18px] rounded-full flex items-center justify-center border-2 border-card">
                        {item.badge}
                      </span>
                    )}
                  </div>
                  <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">{item.name}</span>
                </div>
              </Link>
            );
          })}

          {user?.tipoConta === 'criador' && (
            <button
              onClick={() => {
                if (user.verificado) setCreatePostOpen(true);
              }}
              disabled={!user.verificado}
              aria-label="Criar"
              title={!user.verificado ? "A tua conta está pendente de aprovação do administrador" : undefined}
              className={cn(
                "flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 text-left w-full",
                !user.verificado 
                  ? "opacity-50 cursor-not-allowed" 
                  : "cursor-pointer group hover:bg-secondary text-foreground"
              )}
            >
              <PlusSquare className={cn("w-6 h-6 stroke-[1.5px]", user.verificado && "group-hover:scale-110 transition-transform")} />
              <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">Criar</span>
            </button>
          )}

          {user?.tipoConta === 'criador' && (
            user.verificado ? (
              <Link href="/ir-em-direto" aria-label="Ir em Direto">
                <div className={cn(
                  "flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 cursor-pointer group hover:bg-secondary",
                  location.startsWith('/ir-em-direto') ? "text-primary font-semibold" : "text-foreground"
                )}>
                  <Radio className={cn(
                    "w-6 h-6",
                    location.startsWith('/ir-em-direto')
                      ? "stroke-[2.5px] text-red-600 dark:text-red-500 animate-pulse"
                      : "stroke-[1.5px] text-red-600 dark:text-red-500 group-hover:scale-110 transition-transform"
                  )} />
                  <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">Ir em Direto</span>
                </div>
              </Link>
            ) : (
              <div
                title="A tua conta está pendente de aprovação do administrador"
                role="img" aria-label="Ir em Direto (indisponível: conta pendente de aprovação)"
                className="flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl opacity-50 cursor-not-allowed text-foreground"
              >
                <Radio className="w-6 h-6 stroke-[1.5px] text-muted-foreground" />
                <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">Ir em Direto</span>
              </div>
            )
          )}

          <Link href={user ? `/perfil/${user.username}` : '/login'} aria-label="Perfil">
            <div className={cn(
              "flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 cursor-pointer group hover:bg-secondary",
              location.startsWith('/perfil') ? "text-primary font-semibold" : "text-foreground"
            )}>
              <Avatar className="w-6 h-6 border border-border group-hover:scale-110 transition-transform">
                <AvatarImage src={user?.avatarUrl || ''} />
                <AvatarFallback className="bg-secondary text-[10px]"><UserIcon className="w-4 h-4" /></AvatarFallback>
              </Avatar>
              <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">Perfil</span>
            </div>
          </Link>

          {user?.tipoConta === 'criador' ? (
            <Link href="/definicoes/monetizacao" aria-label="Painel Criador">
              <div className={cn(
                "flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 cursor-pointer group hover:bg-secondary",
                location.startsWith('/definicoes/monetizacao') ? "text-primary font-semibold" : "text-foreground"
              )}>
                <BarChart className={cn("w-6 h-6", location.startsWith('/definicoes/monetizacao') ? "stroke-[2.5px]" : "stroke-[1.5px] group-hover:scale-110 transition-transform")} />
                <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">Painel Criador</span>
              </div>
            </Link>
          ) : (
            <Link href="/tornar-criador" aria-label={pedidoEmAnalise ? 'Pedido em análise' : 'Tornar-se Criador'}>
              <div className={cn(
                "flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 cursor-pointer group hover:bg-primary/10 border border-transparent hover:border-primary/30",
                location.startsWith('/tornar-criador') ? "text-primary font-semibold bg-primary/10 border-primary/30" : "text-primary dark:text-primary/90"
              )}>
                <Sparkles className="w-6 h-6 stroke-[1.5px] group-hover:scale-110 transition-transform" />
                <span className="hidden lg:block text-[14px] [@media(min-height:900px)]:text-[16px] font-semibold">{pedidoEmAnalise ? 'Pedido em análise' : 'Tornar-se Criador'}</span>
              </div>
            </Link>
          )}
        </nav>

        <div className="shrink-0 px-3 lg:px-4 py-[var(--sb-foot-py)] mt-auto flex flex-col gap-[var(--sb-foot-gap)]">
          {/* Carteira / Saldo: um item do menu como os outros (alinhado à esquerda, mesma altura, padding e tipografia) */}
          {saldo !== null && (
            <Link href="/carteira" aria-label={`Carteira, ${saldo.toLocaleString('pt-PT', GRUPO_KZ)} Kz`}>
              <div
                data-testid="menu-carteira"
                className={cn(
                  "group flex items-center gap-4 px-3 h-[calc(1.5rem+2*var(--sb-py))] [@media(min-height:900px)]:h-[calc(25.5px+2*var(--sb-py))] rounded-xl transition-all duration-200 cursor-pointer hover:bg-secondary",
                  location.startsWith('/carteira') ? "text-primary font-semibold" : "text-foreground"
                )}
              >
                <MoneyIcon className={cn("w-6 h-6 shrink-0", location.startsWith('/carteira') ? "stroke-[2.5px]" : "stroke-[1.5px] group-hover:scale-110 transition-transform")} />
                <div className="hidden lg:flex flex-col leading-tight flex-1 min-w-0">
                  <span className="text-[15px] [@media(min-height:900px)]:text-[17px]">Carteira</span>
                  <span className="text-xs font-normal text-muted-foreground truncate">{saldo.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>
                </div>
                <button
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); setTopUpOpen(true); }}
                  className="relative hidden lg:flex w-7 h-7 rounded-full items-center justify-center text-muted-foreground hover:text-primary transition-colors shrink-0 after:content-[''] after:absolute after:-inset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title="Carregar carteira"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </Link>
          )}
          {/* Alternar entre modo noturno (padrão) e diurno */}
          <button
            type="button"
            onClick={alternarTema}
            aria-pressed={!noturno}
            aria-label={noturno ? 'Mudar para o modo diurno' : 'Mudar para o modo noturno'}
            data-testid="tema-sidebar"
            className="flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 cursor-pointer group hover:bg-secondary w-full"
          >
            {noturno
              ? <Sun className="w-6 h-6 stroke-[1.5px] group-hover:scale-110 transition-transform" />
              : <Moon className="w-6 h-6 stroke-[1.5px] group-hover:scale-110 transition-transform" />}
            <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">{noturno ? 'Modo diurno' : 'Modo noturno'}</span>
          </button>
          <Popover>
            <PopoverTrigger asChild>
              <button aria-label="Mais" className="flex items-center gap-4 px-3 py-[var(--sb-py)] rounded-xl transition-all duration-200 cursor-pointer group hover:bg-secondary w-full">
                <Menu className="w-6 h-6 stroke-[1.5px] group-hover:scale-110 transition-transform" />
                <span className="hidden lg:block text-[15px] [@media(min-height:900px)]:text-[17px]">Mais</span>
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-56 p-2 rounded-xl border-border bg-card shadow-lg dark:shadow-2xl mb-2" side="top" align="start">
              <div className="flex flex-col gap-1">
                <Link href="/definicoes">
                  <Button variant="ghost" className="w-full justify-start gap-3 rounded-lg h-11 px-3">
                    <Settings className="w-5 h-5" /> Definições
                  </Button>
                </Link>
                <InstalarAppItem />
                <div className="h-px bg-border my-1" />
                <Button variant="ghost" className="w-full justify-start gap-3 rounded-lg h-11 px-3 text-destructive hover:text-destructive hover:bg-destructive/10" onClick={logout}>
                  <LogOut className="w-5 h-5" /> Terminar sessão
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </aside>

      {/* Main Content Area: em md+ a altura é a do ecrã e só o contentor do centro faz scroll (menu e colunas laterais ficam parados) */}
      <main className={cn(
        "flex-1 md:ml-[5rem] lg:ml-[245px] w-full min-h-[100dvh] md:min-h-0 md:h-[100dvh] md:overflow-hidden",
        isLiveWatching ? "pb-0" : "pb-[60px] md:pb-0"
      )}>
        <div id="conteudo-scroll" data-scroll-centro="" tabIndex={-1} className="scroll-centro outline-none md:h-full md:overflow-y-auto md:overscroll-contain">
          {children}
          {comRodape && !rodapeNoCentro && <RodapeLegal className="max-w-screen-xl mx-auto px-4 mt-8 pb-4" />}
        </div>
      </main>

      <CreatePostModal open={createPostOpen} onClose={() => setCreatePostOpen(false)} />
      <TopUpModal open={topUpOpen} onClose={() => setTopUpOpen(false)} />
      {/* Cartão inicial do conteúdo +18: só aparece a quem ainda não escolheu (preferência nula) */}
      <Mais18Card />

      {/* Mobile Bottom Navigation */}
      {!isLiveWatching && (
        <nav className="md:hidden fixed bottom-0 left-0 right-0 h-[60px] bg-card border-t border-border z-50 flex items-center justify-around px-[4px]">
          {navItems.map((item) => {
            const isActive = location.startsWith(item.path);
            // PR 20: a criadora tem 8 posições; abaixo de 360 px «Coleções» passa para o «Mais» (7 posições, cada uma ≥ 44 px, como o fã)
            const passaParaMais = criadora && item.path === '/colecoes';
            return (
              <Link key={item.path} href={item.path} aria-label={item.name} data-testid={item.path === '/colecoes' ? 'navbar-colecoes' : undefined} className={cn("flex-1 min-h-[44px] flex items-center justify-center py-2 relative", passaParaMais && "max-[360px]:hidden")}>
                <item.icon className={cn("w-5 h-5 transition-transform", isActive ? "stroke-[2.5px] text-primary" : "stroke-[1.5px] text-foreground")} />
                {item.badge && (
                  <span className="absolute top-1 right-2 bg-primary text-white text-[9px] font-bold px-1 min-w-[14px] h-[14px] rounded-full flex items-center justify-center border border-card">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
          <Link href={user ? `/perfil/${user.username}` : '/login'} aria-label="O meu perfil" className="flex-1 min-h-[44px] flex items-center justify-center py-2">
            <Avatar className={cn("w-5 h-5 transition-transform", location.startsWith('/perfil') ? "ring-2 ring-primary ring-offset-1 ring-offset-card" : "")}>
              <AvatarImage src={user?.avatarUrl || ''} />
              <AvatarFallback className="bg-secondary"><UserIcon className="w-3 h-3" /></AvatarFallback>
            </Avatar>
          </Link>

          {user?.tipoConta === 'criador' && (
            <Link href="/definicoes/monetizacao" aria-label="Painel de monetização" className="flex-1 min-h-[44px] flex items-center justify-center py-2">
              <BarChart className={cn(
                "w-5 h-5 transition-transform",
                location.startsWith('/definicoes/monetizacao') ? "stroke-[2.5px] text-primary" : "stroke-[1.5px] text-foreground"
              )} />
            </Link>
          )}
          {/* «Mais» no telemóvel: Carteira, «Carregar Carteira», Definições e «Terminar sessão» (o «Mais» do computador está na barra lateral, que aqui não existe) */}
          <MenuMaisMovel aoCarregar={() => setTopUpOpen(true)} colecoes={criadora} />
        </nav>
      )}
    </div>
  );
}