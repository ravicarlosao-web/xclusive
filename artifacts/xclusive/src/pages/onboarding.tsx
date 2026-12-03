import { useState } from 'react';
import { useLocation } from 'wouter';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useUpdateProfile, useGetUserSuggestions, useFollowUser } from '@workspace/api-client-react';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { Check, ArrowRight, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { mensagemDeErro } from '@/lib/erroApi';

import { VerifiedIcon } from '@/components/shared/VerifiedIcon';

/** Passos: 1 bio e link · 2 tipo de conta · 3 pessoas a seguir. (A foto de perfil faz-se em Definições; os interesses não tinham onde ser guardados e saíram.) */
const TOTAL_PASSOS = 3;

export default function Onboarding() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const [step, setStep] = useState(1);
  const updateProfile = useUpdateProfile();

  // State for form
  const [bio, setBio] = useState(user?.bio || '');
  const [link, setLink] = useState(user?.link || '');
  // Escolha do passo 2: não se grava no servidor (a conta só passa a criadora com a verificação de identidade); «criador» leva a /tornar-criador no fim.
  const [tipoConta, setTipoConta] = useState<'pessoal' | 'criador'>('pessoal');

  const destinoFinal = tipoConta === 'criador' ? '/tornar-criador' : '/home';

  /** Mensagem clara para uma falha ao guardar (o servidor diz o campo em `details`); a pessoa fica no mesmo passo e pode tentar de novo. */
  const mensagemDoErroAoGuardar = (err: unknown): string => {
    const e = err as { status?: number; data?: { details?: { campo?: string }[] } } | null;
    const campo = e?.data?.details?.[0]?.campo;
    if (e?.status === 400 && campo === 'link') return 'O link tem de começar por http:// ou https://.';
    if (e?.status === 400 && campo === 'bio') return 'A biografia pode ter no máximo 500 caracteres.';
    return mensagemDeErro(err);
  };

  const handleNext = async () => {
    try {
      if (step === 1) {
        await updateProfile.mutateAsync({ data: { bio, link } });
        setStep(2);
      } else if (step === 2) {
        setStep(3);
      } else {
        setLocation(destinoFinal);
      }
    } catch (err) {
      toast.error(mensagemDoErroAoGuardar(err));
    }
  };

  return (
    <div className="min-h-[100dvh] bg-background flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-lg">
        {/* Progress */}
        <div className="flex items-center gap-2 mb-8" role="progressbar" aria-label="Progresso" aria-valuemin={1} aria-valuemax={TOTAL_PASSOS} aria-valuenow={step} aria-valuetext={`Passo ${step} de ${TOTAL_PASSOS}`} data-testid="onboarding-progresso">
          {Array.from({ length: TOTAL_PASSOS }, (_, i) => i + 1).map((s) => (
            <div
              key={s}
              className={`h-2 flex-1 rounded-full ${s <= step ? 'bg-primary' : 'bg-secondary'}`}
            />
          ))}
        </div>

        <div className="bg-card border border-border rounded-2xl p-6 sm:p-8 shadow-sm dark:shadow-2xl min-h-[400px] flex flex-col">
          {step === 1 && (
            <div className="flex-1 flex flex-col">
              <h1 className="text-2xl font-bold mb-2">A tua bio e link</h1>
              <p className="text-muted-foreground mb-8">Fala um pouco sobre ti. Podes saltar e preencher mais tarde.</p>

              <div className="space-y-4 mb-auto">
                <div>
                  <label htmlFor="onb-bio" className="text-sm font-medium mb-1.5 block">Biografia</label>
                  <Textarea
                    id="onb-bio"
                    placeholder="Conta-nos a tua história..."
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    className="resize-none h-24 bg-secondary/50 text-base md:text-base"
                  />
                </div>
                <div>
                  <label htmlFor="onb-link" className="text-sm font-medium mb-1.5 block">Link (opcional)</label>
                  <Input
                    id="onb-link"
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="https://..."
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    className="h-12 bg-secondary/50 text-base md:text-base"
                  />
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="flex-1 flex flex-col">
              <h1 className="text-2xl font-bold mb-2">Tipo de Conta</h1>
              <p className="text-muted-foreground mb-8">Como pretendes usar o Xclusive?</p>

              <div className="grid gap-4 mb-auto">
                <button
                  type="button"
                  aria-pressed={tipoConta === 'pessoal'}
                  onClick={() => setTipoConta('pessoal')}
                  className={`flex flex-col items-start p-4 border rounded-xl transition-all ${tipoConta === 'pessoal' ? 'border-primary bg-primary/10' : 'border-border bg-secondary/50 hover:bg-secondary'}`}
                >
                  <span className="font-bold mb-1">Pessoal</span>
                  <span className="text-sm text-muted-foreground text-left">Quero descobrir conteúdo, seguir criadores e interagir com os meus amigos.</span>
                </button>
                <button
                  type="button"
                  aria-pressed={tipoConta === 'criador'}
                  onClick={() => setTipoConta('criador')}
                  className={`flex flex-col items-start p-4 border rounded-xl transition-all ${tipoConta === 'criador' ? 'border-primary bg-primary/10' : 'border-border bg-secondary/50 hover:bg-secondary'}`}
                >
                  <span className="font-bold mb-1 text-primary">Criador</span>
                  <span className="text-sm text-muted-foreground text-left">Quero partilhar o meu conteúdo, criar subscrições exclusivas e ganhar dinheiro.</span>
                  {tipoConta === 'criador' && <span className="text-xs text-muted-foreground text-left mt-2" data-testid="onboarding-criador-aviso">No fim, vais verificar a tua identidade para ativar a conta de criador (podes fazê-lo mais tarde).</span>}
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <Sugestoes onComplete={() => setLocation(destinoFinal)} />
          )}

          {step < TOTAL_PASSOS && (
            <Button
              className="w-full mt-6 h-12 text-base font-bold bg-primary hover:bg-primary/90 text-white sticky bottom-20 md:bottom-3 z-10 shadow-lg"
              data-testid="onboarding-continuar"
              onClick={handleNext}
              disabled={updateProfile.isPending}
            >
              {updateProfile.isPending ? <Loader2 className="animate-spin w-5 h-5" /> : (
                <>Continuar <ArrowRight className="w-5 h-5 ml-2" /></>
              )}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Sugestoes({ onComplete }: { onComplete: () => void }) {
  const { data, isLoading } = useGetUserSuggestions({ query: { queryKey: ['/api/users/suggestions'] } });
  const followUser = useFollowUser();
  const [followedIds, setFollowedIds] = useState<number[]>([]);

  const handleFollow = (id: number, username: string) => {
    if (followedIds.includes(id)) {
      setFollowedIds(followedIds.filter(fid => fid !== id));
    } else {
      setFollowedIds([...followedIds, id]);
      followUser.mutate({ username });
    }
  };

  return (
    <div className="flex-1 flex flex-col">
      <h1 className="text-2xl font-bold mb-2">Pessoas a seguir</h1>
      <p className="text-muted-foreground mb-6">Começa a construir o teu feed.</p>
      
      <div className="space-y-4 mb-auto overflow-y-auto max-h-[250px] pr-2">
        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="animate-spin w-8 h-8 text-primary" /></div>
        ) : (
          data?.slice(0, 5).map(user => {
            const isFollowed = followedIds.includes(user.id);
            return (
              <div key={user.id} className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Avatar>
                    <AvatarImage src={user.avatarUrl || ''} />
                    <AvatarFallback>{user.username[0]}</AvatarFallback>
                  </Avatar>
                  <div>
                    <div className="font-semibold text-sm flex items-center gap-1">
                      {user.username}
                      {user.verificado && (
                        <VerifiedIcon className="w-3 h-3 text-primary fill-current" />
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground truncate w-[120px] sm:w-[200px]">{user.nomeExibicao}</div>
                  </div>
                </div>
                <Button 
                  size="sm" 
                  variant={isFollowed ? "secondary" : "default"}
                  className={!isFollowed ? "bg-primary text-white hover:bg-primary/90" : ""}
                  onClick={() => handleFollow(user.id, user.username)}
                >
                  {isFollowed ? <Check className="w-4 h-4" /> : 'Seguir'}
                </Button>
              </div>
            );
          })
        )}
      </div>

      <Button 
        className="w-full mt-6 h-12 text-base font-bold bg-primary hover:bg-primary/90 text-white sticky bottom-20 md:bottom-3 z-10 shadow-lg"
        data-testid="onboarding-continuar"
        onClick={onComplete}
      >
        Concluir
      </Button>
    </div>
  );
}