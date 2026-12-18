import { useState, useRef } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { RedesSociaisCampos, type ValoresRedes, type ErrosRedes } from '@/components/settings/RedesSociaisCampos';
import type { RedeId } from '@/lib/redesSociais';
import { useUpdateProfile } from '@workspace/api-client-react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { FeedHeader } from '@/components/feed/FeedHeader';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useColunaParada } from '@/hooks/useColunaParada';
import { Loader2, Camera, User, Lock, Shield, LogOut, Star, Sun, Moon, Check } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { MinhasSubscricoes } from '@/components/subscricoes/MinhasSubscricoes';
import { Mais18Opcoes } from '@/components/shared/Mais18';
import { EncerrarContaDialog } from '@/components/shared/EncerrarContaDialog';
import { AlterarPassword } from '@/components/settings/AlterarPassword';
import { DefinirPassword } from '@/components/settings/DefinirPassword';
import { GoogleConta } from '@/components/settings/GoogleConta';
import { VerificarEmail } from '@/components/settings/VerificarEmail';
import { useEmailVerificado } from '@/hooks/useEmailVerificado';
import { MostrarOnline } from '@/components/settings/MostrarOnline';
import { QuemPodeEscrever, ContasBloqueadas } from '@/components/mensagens/PrivacidadeMensagens';
import { MensagensPrioritariasDefinicao } from '@/components/mensagens/MensagensPrioritariasDefinicao';
import { ColabDefinicao } from '@/components/colab/ColabDefinicao';
import { useTema } from '@/hooks/useTema';
import { cn } from '@/lib/utils';
import { Link } from 'wouter';
import { enviarImagem } from '@/lib/uploadImagem';
import { avisoFicheiroGrande } from '@/lib/limitesUpload';
import { mensagemDeErro } from '@/lib/erroApi';
import { InstalarAppDefinicoes } from '@/components/shared/PwaAvisos';

const SECCOES = [
  { id: 'profile', rotulo: 'Editar Perfil', Icone: User, testid: undefined },
  { id: 'privacy', rotulo: 'Privacidade', Icone: Lock, testid: undefined },
  { id: 'aparencia', rotulo: 'Aparência', Icone: Sun, testid: 'tab-aparencia' },
  { id: 'subscricoes', rotulo: 'Subscrições', Icone: Star, testid: 'tab-subscricoes' },
  { id: 'security', rotulo: 'Segurança', Icone: Shield, testid: undefined },
] as const;

/** Bloco «Email» do separador Segurança: estado da verificação e botão de envio. */
function BlocoEmail() {
  const { estado, recarregar } = useEmailVerificado();
  return (
    <section className="border border-border rounded-xl p-4 space-y-3" aria-label="Verificação de email" data-testid="bloco-email">
      <h3 className="font-bold">Email</h3>
      <VerificarEmail estado={estado} aoAtualizar={() => { void recarregar(); }} aoVerificarOutraVez={() => { void recarregar(); }} />
    </section>
  );
}

export default function Settings() {
  const { user, logout, isMockMode, updateAvatarUrl } = useAuth();
  const [encerrarAberto, setEncerrarAberto] = useState(false);
  const updateProfile = useUpdateProfile();
  const { toast } = useToast();
  const { tema, definir: definirTema } = useTema();
  const [seccao, setSeccao] = useState<string>(() => { try { const a = new URLSearchParams(window.location.search).get('aba'); return a === 'subscricoes' ? a : 'profile'; } catch { return 'profile'; } });   // «Gerir» das Coleções leva à aba das subscrições
  // lg para cima: o menu das secções vai para a coluna direita; abaixo: fila de pílulas por baixo do cabeçalho
  const largo = useMediaQuery('(min-width: 1024px)');
  const colunaRef = useColunaParada<HTMLElement>(largo);

  const [nomeExibicao, setNomeExibicao] = useState(user?.nomeExibicao || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [link, setLink] = useState(user?.link || '');
  // Redes sociais (só criadoras): valor de cada campo = o link guardado (https://…) ou o que a pessoa escreve; erros por campo vêm do servidor.
  const redesIniciais = (): ValoresRedes => { const v = { instagram: '', tiktok: '', youtube: '', snapchat: '', x: '' } as ValoresRedes; for (const r of user?.redesSociais ?? []) if (r.rede in v) v[r.rede as RedeId] = r.url; return v; };
  const [redes, setRedes] = useState<ValoresRedes>(redesIniciais);
  const [errosRedes, setErrosRedes] = useState<ErrosRedes>({});
  const mostrarRedes = user?.tipoConta === 'criador' && !isMockMode;
  // «Conta privada» deixou de ser editável (a regra só protege parte do conteúdo); o valor atual continua a ser reenviado para não alterar contas existentes.
  const [privado] = useState(user?.privado || false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSaveProfile = async () => {
    try {
      setErrosRedes({});
      const r = await updateProfile.mutateAsync({ data: { nomeExibicao, bio, link, privado, ...(mostrarRedes ? { redesSociais: redes } : {}) } });
      if (mostrarRedes) { const v = { instagram: '', tiktok: '', youtube: '', snapchat: '', x: '' } as ValoresRedes; for (const x of r.redesSociais ?? []) if (x.rede in v) v[x.rede as RedeId] = x.url; setRedes(v); }   // mostra o que o servidor guardou (forma canónica)
      toast({ title: 'Perfil atualizado com sucesso' });
    } catch (error) {
      const erros = (error as { data?: { erros?: ErrosRedes } } | null)?.data?.erros;
      if (erros && typeof erros === 'object') {
        setErrosRedes(erros);
        toast({ variant: 'destructive', title: 'Corrige as redes sociais assinaladas' });
      } else {
        toast({ variant: 'destructive', title: 'Erro ao atualizar perfil' });
      }
    }
  };

  const handleAvatarClick = () => {
    fileInputRef.current?.click();
  };

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Reset input so the same file can be re-selected if needed
    e.target.value = '';

    if (!file.type.startsWith('image/')) {
      toast({ variant: 'destructive', title: 'Seleciona uma imagem (JPG, PNG, WEBP, GIF)' });
      return;
    }
    const grande = avisoFicheiroGrande(file);   // acima do limite: recusa logo, sem enviar nada
    if (grande) { toast({ variant: 'destructive', title: 'Foto demasiado grande', description: grande }); return; }

    setIsUploadingAvatar(true);
    try {
      let avatarUrl: string;
      // URL a mostrar já (assinado, vem do upload); avatarUrl é o canónico que se guarda.
      let avatarVisualizacao: string | null = null;

      if (isMockMode) {
        // Em modo mock não há servidor disponível — usamos um blob URL local
        avatarUrl = URL.createObjectURL(file);
      } else {
        const enviado = await enviarImagem(file, 'avatar');
        avatarUrl = enviado.url;
        avatarVisualizacao = enviado.urlVisualizacao;
        await updateProfile.mutateAsync({ data: { avatarUrl } });
      }

      updateAvatarUrl(avatarVisualizacao ?? avatarUrl);
      toast({ title: 'Foto de perfil atualizada!' });
    } catch (err) {
      console.error(err);
      const st = (err as { status?: number } | null)?.status;
      toast({ variant: 'destructive', title: 'Erro ao atualizar foto de perfil', ...(st === 413 || st === 415 ? { description: mensagemDeErro(err) } : {}) });   // só as recusas de tamanho/tipo explicam a causa
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const gatilhoPilula = 'min-h-[44px] shrink-0 gap-2 rounded-full bg-secondary px-5 text-sm font-semibold text-muted-foreground shadow-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-primary/10 data-[state=active]:font-bold data-[state=active]:text-primary data-[state=active]:shadow-none';
  const gatilhoMenu = 'min-h-[48px] w-full justify-start gap-3 rounded-xl px-4 text-[15px] font-medium text-muted-foreground shadow-none transition-colors hover:bg-secondary/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-secondary data-[state=active]:font-bold data-[state=active]:text-foreground data-[state=active]:shadow-none';

  // Mesmo desenho de Início, Explorar e Notificações: centro de 640 px com bordas laterais; o menu das secções vai para a coluna direita
  return (
    <Tabs value={seccao} onValueChange={setSeccao} orientation={largo ? 'vertical' : 'horizontal'}
      className="flex justify-center w-full max-w-screen-xl mx-auto gap-12 px-0 sm:px-4 md:pr-1.5">
      <div className="w-full min-w-0 max-w-[640px] shrink sm:border-x sm:border-border min-h-[100dvh]">
        <FeedHeader titulo="Definições" semMenu />

        {!largo && <InstalarAppDefinicoes />}

        {!largo && (
          <TabsList aria-label="Secções das Definições" data-testid="definicoes-pilulas"
            className="flex h-auto w-full justify-start gap-2 overflow-x-auto rounded-none border-b border-border bg-transparent px-4 py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {SECCOES.map(({ id, rotulo, Icone, testid }) => (
              <TabsTrigger key={id} value={id} data-testid={testid ?? `tab-${id}`} className={gatilhoPilula}>
                <Icone className="h-4 w-4" aria-hidden="true" /> {rotulo}
              </TabsTrigger>
            ))}
          </TabsList>
        )}

        <div className="px-4 py-6 sm:px-6">
          <TabsContent value="profile" className="mt-0 space-y-8 focus-visible:outline-none">
            <div>
              <h2 className="text-xl font-bold mb-6">Informação Pública</h2>
              
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
                onChange={handleAvatarChange}
              />
              <div className="flex items-center gap-6 mb-8">
                <div className="relative group cursor-pointer" onClick={handleAvatarClick}>
                  <Avatar className="w-24 h-24 border-2 border-border group-hover:opacity-80 transition-opacity">
                    <AvatarImage src={user?.avatarUrl || ''} />
                    <AvatarFallback>{user?.username?.[0]}</AvatarFallback>
                  </Avatar>
                  <div className="absolute inset-0 bg-black/40 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    {isUploadingAvatar
                      ? <Loader2 className="w-6 h-6 text-white animate-spin" />
                      : <Camera className="w-6 h-6 text-white" />}
                  </div>
                </div>
                <div className="min-w-0">
                  <h3 className="truncate font-bold">{user?.username}</h3>
                  <button
                    type="button"
                    onClick={handleAvatarClick}
                    disabled={isUploadingAvatar}
                    className="inline-flex min-h-11 items-center text-sm text-primary font-medium hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isUploadingAvatar ? 'A carregar...' : 'Alterar foto de perfil'}
                  </button>
                </div>
              </div>

              <div className="space-y-5">
                <div>
                  <Label htmlFor="campo-nome-exibicao" className="text-muted-foreground mb-2 block">Nome de exibição</Label>
                  <Input 
                    id="campo-nome-exibicao"
                    value={nomeExibicao} 
                    onChange={(e) => setNomeExibicao(e.target.value)} 
                    className="bg-secondary/50 h-11"
                  />
                </div>
                <div>
                  <Label htmlFor="campo-biografia" className="text-muted-foreground mb-2 block">Biografia</Label>
                  <Textarea 
                    id="campo-biografia"
                    value={bio} 
                    onChange={(e) => setBio(e.target.value)} 
                    className="bg-secondary/50 resize-none h-24"
                  />
                  <p className="text-xs text-muted-foreground mt-1">Conta um pouco sobre ti na tua bio.</p>
                </div>
                <div>
                  <Label htmlFor="campo-website" className="text-muted-foreground mb-2 block">Website</Label>
                  <Input 
                    id="campo-website"
                    value={link} 
                    onChange={(e) => setLink(e.target.value)} 
                    className="bg-secondary/50 h-11"
                  />
                </div>
                {mostrarRedes && <RedesSociaisCampos valores={redes} erros={errosRedes} onChange={(rede, v) => { setRedes((a) => ({ ...a, [rede]: v })); setErrosRedes((e) => ({ ...e, [rede]: undefined })); }} desativado={updateProfile.isPending} />}
              </div>

              <Button 
                onClick={handleSaveProfile} 
                disabled={updateProfile.isPending}
                className="mt-8 h-11 bg-primary hover:bg-primary/90 text-white font-bold"
              >
                {updateProfile.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                Guardar Alterações
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="privacy" className="mt-0 space-y-8">
            <h2 className="text-xl font-bold mb-6">Privacidade da Conta</h2>
            
            {/* «Estado de Atividade» e «Notificações» escondidos: os interruptores não gravavam nada (sem backend). */}

            {/* Mensagens: quem pode escrever-te (só criadores) e contas bloqueadas (todos); não aparece em modo mock (sem API) */}
            {!isMockMode && user && (
              <div className="space-y-8 pt-4 border-t border-border" data-testid="privacidade-mensagens">
                {user.tipoConta === 'criador' && <QuemPodeEscrever atual={user.quemPodeEscrever} />}
                {user.tipoConta === 'criador' && <MensagensPrioritariasDefinicao />}   {/* PR 22: só criadora verificada e com o interruptor global ligado */}
                {user.tipoConta === 'criador' && <ColabDefinicao />}   {/* PR 25: só criadora verificada e com o Colab ligado */}
                {user.tipoConta === 'criador' && <MostrarOnline atual={user.mostrarOnline} />}
                <ContasBloqueadas />
              </div>
            )}

            {/* Conteúdo +18: escolha atual, data e alteração (não aparece em modo mock, onde a conta não tem este campo) */}
            {!isMockMode && user && user.preferenciaMais18 !== undefined && (
              <div className="space-y-4 pt-4 border-t border-border" data-testid="mais18-definicoes">
                <h2 className="text-xl font-bold">Conteúdo +18</h2>
                <div className="p-4 border border-border rounded-xl space-y-1">
                  <p className="text-base font-bold" data-testid="mais18-atual">
                    {user.preferenciaMais18 === 'ver'
                      ? 'A ver conteúdo +18'
                      : user.preferenciaMais18 === 'filtrar'
                        ? 'A filtrar conteúdo +18'
                        : 'Ainda não escolheste (o conteúdo +18 fica filtrado)'}
                  </p>
                  <p className="text-sm text-muted-foreground" data-testid="mais18-data">
                    {user.preferenciaMais18Em
                      ? `Escolha feita a ${new Date(user.preferenciaMais18Em).toLocaleDateString('pt-PT', { day: 'numeric', month: 'long', year: 'numeric' })}.`
                      : 'Sem escolha registada.'}
                  </p>
                </div>
                <Mais18Opcoes atual={user.preferenciaMais18 ?? null} />
              </div>
            )}
          </TabsContent>

          <TabsContent value="aparencia" className="mt-0 space-y-6 focus-visible:outline-none" data-testid="aparencia">
            <div>
              <h2 className="text-xl font-bold mb-2">Aparência</h2>
              <p className="text-sm text-muted-foreground">Escolhe o modo de cor da aplicação. O modo noturno é o padrão.</p>
            </div>
            <div role="radiogroup" aria-label="Modo de cor" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {([
                { valor: 'noturno', titulo: 'Noturno', sub: 'Fundo preto (padrão)', Icone: Moon },
                { valor: 'diurno', titulo: 'Diurno', sub: 'Fundo branco', Icone: Sun },
              ] as const).map(({ valor, titulo, sub, Icone }) => {
                const ativo = tema === valor;
                return (
                  <button
                    key={valor}
                    type="button"
                    role="radio"
                    aria-checked={ativo}
                    data-testid={`tema-${valor}`}
                    onClick={() => definirTema(valor)}
                    className={cn(
                      'flex items-center gap-3 rounded-xl border p-4 min-h-[56px] text-left transition-colors',
                      ativo ? 'border-primary bg-primary/10' : 'border-border bg-secondary/30 hover:bg-secondary',
                    )}
                  >
                    <Icone className="w-5 h-5 shrink-0" />
                    <span className="flex-1">
                      <span className="block font-semibold">{titulo}</span>
                      <span className="block text-xs text-muted-foreground">{sub}</span>
                    </span>
                    {ativo && <Check className="w-5 h-5 text-primary shrink-0" />}
                  </button>
                );
              })}
            </div>
          </TabsContent>

          <TabsContent value="subscricoes" className="mt-0 focus-visible:outline-none">
            <MinhasSubscricoes />
          </TabsContent>

          <TabsContent value="security" className="mt-0 space-y-8">
            <h2 className="text-xl font-bold mb-6">Segurança</h2>
            
            <div className="space-y-4">
              <BlocoEmail />
              {!isMockMode && <GoogleConta />}
              {user?.temPassword === false ? <DefinirPassword /> : <AlterarPassword />}
              <Button variant="outline" className="w-full justify-start text-left h-12">
                Autenticação de Dois Fatores (2FA)
              </Button>
            </div>

            <div className="pt-8 mt-8 border-t border-border space-y-2">
              <Link href="/ajuda" data-testid="definicoes-ajuda" className="inline-flex min-h-[48px] w-full items-center gap-2 rounded-md px-4 text-[15px] font-medium text-foreground hover:bg-secondary/60 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-auto">Ajuda e contacto</Link>
              <Button 
                variant="ghost" 
                onClick={logout}
                className="text-destructive hover:text-destructive hover:bg-destructive/10 justify-start h-12 px-4 w-full sm:w-auto font-bold"
              >
                <LogOut className="w-5 h-5 mr-2" /> Terminar Sessão
              </Button>
            </div>

            {/* Zona de perigo: encerrar a própria conta (só com a API real) */}
            {!isMockMode && (
              <div className="pt-8 mt-8 border-t border-destructive/40 space-y-3" data-testid="zona-perigo">
                <h3 className="text-lg font-bold text-destructive">Zona de perigo</h3>
                <p className="text-sm text-muted-foreground">Encerrar a conta torna-a inacessível e invisível. Podes pedir a reabertura nos primeiros 30 dias.</p>
                <Button variant="outline" onClick={() => setEncerrarAberto(true)} data-testid="encerrar-conta-abrir" className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive min-h-[44px]">
                  Encerrar a minha conta
                </Button>
                <EncerrarContaDialog aberto={encerrarAberto} onFechar={() => setEncerrarAberto(false)} />
              </div>
            )}
          </TabsContent>
        </div>
      </div>

      {/* Coluna direita (lg+): o menu das secções, parado e sempre à vista */}
      {largo && (
        <aside ref={colunaRef} aria-label="Menu das Definições" data-testid="definicoes-menu"
          className="coluna-direita hidden lg:flex flex-col lg:sticky lg:top-0 lg:h-[100dvh] lg:self-start w-[320px] xl:w-[400px] flex-shrink-0">
          <TabsList aria-label="Secções das Definições" className="flex h-auto w-full flex-col items-stretch gap-1 bg-transparent p-0">
            {SECCOES.map(({ id, rotulo, Icone, testid }) => (
              <TabsTrigger key={id} value={id} data-testid={testid ?? `tab-${id}`} className={gatilhoMenu}>
                <Icone className="h-5 w-5" aria-hidden="true" /> {rotulo}
              </TabsTrigger>
            ))}
          </TabsList>
        </aside>
      )}
    </Tabs>
  );
}