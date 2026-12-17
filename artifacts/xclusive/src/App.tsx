import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { Toaster as SonnerToaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Route, Switch, Router as WouterRouter, useLocation } from 'wouter';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { AppLayout } from '@/layouts/AppLayout';
import { PwaAvisos } from '@/components/shared/PwaAvisos';
import { RobotsMeta } from '@/components/shared/RobotsMeta';
import { useEffect } from 'react';
import { useTema } from '@/hooks/useTema';

// Pages
import Login from '@/pages/login';
import PagamentoRetorno from '@/pages/pagamento-retorno';
import Register from '@/pages/register';
import GoogleConcluir from '@/pages/google-concluir';
import Home from '@/pages/home';
import Profile from '@/pages/profile';
import NotFound from '@/pages/not-found';

import Explore from '@/pages/explore';
import MessagesList from '@/pages/messages';
import MessageThread from '@/pages/message-thread';
import Notifications from '@/pages/notifications';
import Colab from '@/pages/colab';
import ColabDetalhe from '@/pages/colab-detalhe';
import Settings from '@/pages/settings';
import Monetization from '@/pages/monetization';
import BoasVindas from '@/pages/boas-vindas';
import Colecoes from '@/pages/colecoes';
import { guardarDestinoDepoisDoLogin } from '@/lib/voltarDepoisLogin';
import Destaque from '@/pages/destaque';
import DestaquesGestao from '@/pages/destaques-gestao';
import Onboarding from '@/pages/onboarding';
import KYCPage from '@/pages/kyc';
import Carteira from '@/pages/carteira';
import EsquecestePassword from '@/pages/esqueceste-password';
import RedefinirPassword from '@/pages/redefinir-password';
import VerificarEmail from '@/pages/verificar-email';
import LivePage from '@/pages/live';
import LivePublishTest from '@/pages/live-publish-test';
import IrEmDireto from '@/pages/ir-em-direto';
import Ajuda from '@/pages/ajuda';
import Termos from '@/pages/legal/termos';
import Privacidade from '@/pages/legal/privacidade';
import Cookies from '@/pages/legal/cookies';
import PoliticaConteudo from '@/pages/legal/politica-de-conteudo';
import DireitosAutor from '@/pages/legal/direitos-de-autor';
import Reembolsos from '@/pages/legal/reembolsos';
import TermosCriadoras from '@/pages/legal/termos-criadoras';
import ModeloConsentimento from '@/pages/legal/modelo-consentimento';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

import { EcraSemLigacao } from '@/components/EcraSemLigacao';

function RedirectTo({ to }: { to: string }) {
  const [, setLocation] = useLocation();
  useEffect(() => { setLocation(to); }, [to, setLocation]);
  return null;
}

// Full-screen protected route — no AppLayout sidebar (used for immersive flows like KYC)
function FullscreenProtectedRoute({ component: Component, path }: { component: any, path: string }) {
  const { isAuthenticated, isLoading, erroLigacao, tentarNovamente } = useAuth();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (!isLoading && !isAuthenticated && !erroLigacao) setLocation('/login');
  }, [isLoading, isAuthenticated, erroLigacao, setLocation]);

  if (erroLigacao) return <EcraSemLigacao onTentar={tentarNovamente} />;
  if (isLoading) return <div className="min-h-[100dvh] bg-background flex items-center justify-center">A carregar...</div>;
  if (!isAuthenticated) return null;
  return <Component />;
}

function ProtectedRoute({ component: Component, ...rest }: { component: any, path: string }) {
  const { isAuthenticated, isLoading, erroLigacao, tentarNovamente } = useAuth();
  const [location, setLocation] = useLocation();

  useEffect(() => {
    if (!isLoading && !isAuthenticated && !erroLigacao) {
      guardarDestinoDepoisDoLogin(location);   // só /colecoes…: depois de entrar, volta aqui
      setLocation('/login');
    }
  }, [isLoading, isAuthenticated, erroLigacao, setLocation]);

  if (erroLigacao) return <EcraSemLigacao onTentar={tentarNovamente} />;

  if (isLoading) {
    return <div className="min-h-[100dvh] bg-background flex items-center justify-center">A carregar...</div>;
  }

  if (!isAuthenticated) return null;

  return (
    <AppLayout>
      <Component />
    </AppLayout>
  );
}

function PublicOnlyRoute({ component: Component, ...rest }: { component: any, path: string }) {
  const { isAuthenticated, isLoading, erroLigacao, tentarNovamente } = useAuth();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (!isLoading && isAuthenticated) {
      setLocation('/home');
    }
  }, [isLoading, isAuthenticated, setLocation]);

  if (erroLigacao) return <EcraSemLigacao onTentar={tentarNovamente} />;
  if (isLoading) return <div className="min-h-[100dvh] bg-background flex items-center justify-center">A carregar...</div>;
  
  if (isAuthenticated) return null;

  return <Component />;
}

function Router() {
  return (
    <Switch>
      {/* Entrada: «/» é o ecrã de login (o mesmo componente de /login), sem redirecionamento: o visitante sem sessão (e o Googlebot) vê-o logo, sem depender da API;
          com sessão guardada espera pela verificação e segue para /home. /login continua como está. */}
      <Route path="/">{() => <PublicOnlyRoute component={Login} path="/" />}</Route>
      <Route path="/login">{(params) => <PublicOnlyRoute component={Login} path="/login" />}</Route>
      <Route path="/google/concluir">{() => <PublicOnlyRoute component={GoogleConcluir} path="/google/concluir" />}</Route>
      <Route path="/registo">{(params) => <PublicOnlyRoute component={Register} path="/registo" />}</Route>
      {/* Central de Ajuda e páginas legais: públicas (abrem com ou sem sessão) */}
      <Route path="/pagamento/retorno">{() => <PagamentoRetorno />}</Route>
      <Route path="/ajuda" component={Ajuda} />
      <Route path="/termos" component={Termos} />
      <Route path="/privacidade" component={Privacidade} />
      <Route path="/cookies" component={Cookies} />
      <Route path="/politica-de-conteudo" component={PoliticaConteudo} />
      <Route path="/direitos-de-autor" component={DireitosAutor} />
      <Route path="/reembolsos" component={Reembolsos} />
      <Route path="/termos-criadoras" component={TermosCriadoras} />
      <Route path="/modelo-consentimento" component={ModeloConsentimento} />
      <Route path="/esqueceste-password">{() => <PublicOnlyRoute component={EsquecestePassword} path="/esqueceste-password" />}</Route>
      {/* Redefinir com a ligação do email: aberta a todos (com ou sem sessão) */}
      <Route path="/redefinir-password" component={RedefinirPassword} />
      <Route path="/verificar-email" component={VerificarEmail} />
      
      {/* Protected Routes */}
      <Route path="/onboarding">{(params) => <ProtectedRoute component={Onboarding} path="/onboarding" />}</Route>
      <Route path="/tornar-criador">{() => <FullscreenProtectedRoute component={KYCPage} path="/tornar-criador" />}</Route>
      <Route path="/home">{(params) => <ProtectedRoute component={Home} path="/home" />}</Route>
      <Route path="/explorar">{(params) => <ProtectedRoute component={Explore} path="/explorar" />}</Route>
      {/* Reels foi removido: links e favoritos antigos seguem para o Início */}
      <Route path="/reels">{() => <RedirectTo to="/home" />}</Route>
      <Route path="/mensagens">{(params) => <ProtectedRoute component={MessagesList} path="/mensagens" />}</Route>
      <Route path="/mensagens/:id">{(params) => <ProtectedRoute component={MessageThread} path="/mensagens/:id" />}</Route>
      <Route path="/notificacoes">{(params) => <ProtectedRoute component={Notifications} path="/notificacoes" />}</Route>
      <Route path="/colab">{() => <ProtectedRoute component={Colab} path="/colab" />}</Route>
      <Route path="/colab/:id">{() => <ProtectedRoute component={ColabDetalhe} path="/colab/:id" />}</Route>
      <Route path="/colecoes">{() => <ProtectedRoute component={Colecoes} path="/colecoes" />}</Route>
      <Route path="/colecoes/assinaturas">{() => <ProtectedRoute component={Colecoes} path="/colecoes/assinaturas" />}</Route>
      <Route path="/colecoes/comprado">{() => <ProtectedRoute component={Colecoes} path="/colecoes/comprado" />}</Route>
      <Route path="/perfil/:username/destaques/:id">{() => <ProtectedRoute component={Destaque} path="/perfil/:username/destaques/:id" />}</Route>
      <Route path="/perfil/:username">{(params) => <ProtectedRoute component={Profile} path="/perfil/:username" />}</Route>
      <Route path="/definicoes">{(params) => <ProtectedRoute component={Settings} path="/definicoes" />}</Route>
      <Route path="/definicoes/monetizacao">{(params) => <ProtectedRoute component={Monetization} path="/definicoes/monetizacao" />}</Route>
      <Route path="/definicoes/monetizacao/destaques">{() => <ProtectedRoute component={DestaquesGestao} path="/definicoes/monetizacao/destaques" />}</Route>
      <Route path="/definicoes/monetizacao/boas-vindas">{() => <ProtectedRoute component={BoasVindas} path="/definicoes/monetizacao/boas-vindas" />}</Route>
      <Route path="/carteira">{(params) => <ProtectedRoute component={Carteira} path="/carteira" />}</Route>
      <Route path="/ir-em-direto">{() => <ProtectedRoute component={IrEmDireto} path="/ir-em-direto" />}</Route>
      <Route path="/live/:streamId">{() => <ProtectedRoute component={LivePage} path="/live/:streamId" />}</Route>
      <Route path="/live-publish-test">{() => <ProtectedRoute component={LivePublishTest} path="/live-publish-test" />}</Route>

      {/* Redirects */}
      <Route path="/feed">{() => <RedirectTo to="/home" />}</Route>

      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  const { noturno } = useTema();

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <RobotsMeta />
          <AuthProvider>
            <Router />
            <PwaAvisos />
          </AuthProvider>
        </WouterRouter>
        <Toaster />
        <SonnerToaster position="bottom-center" theme={noturno ? 'dark' : 'light'} />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;