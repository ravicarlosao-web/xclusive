import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { EMAIL_CONTACTO } from '@/lib/contactos';
import { LinkAjuda } from '@/components/shared/LinkAjuda';
import { Loader2, FlaskConical } from 'lucide-react';
import { AuthSplitLayout, AuthHeader } from '@/components/AuthSplitLayout';
import { AvisoConsentimento } from '@/components/auth/AvisoConsentimento';
import { ContinuarComGoogle } from '@/components/auth/ContinuarComGoogle';
import { escreverSessao, lerSessao, removerSessao } from '@/lib/armazenamento';
import { mensagemDeErro } from '@/lib/erroApi';
import { ATRIBUTOS_EMAIL, CLASSE_CAMPO, CampoPalavraPasse } from '@/components/auth/CamposAuth';

const loginSchema = z.object({
  // Sem espaços nas pontas (o teclado do telemóvel acrescenta um ao autocompletar): tira-se antes de validar.
  email: z.string().trim().email('Email inválido'),
  password: z.string().min(1, 'A palavra-passe é obrigatória'),
});

type LoginFormValues = z.infer<typeof loginSchema>;

/** Marca (por sessão do browser) de que a conta foi suspensa; também é posta pelo AuthContext ao expulsar uma sessão ativa. */
const CHAVE_SUSPENSA = 'xclusive_conta_suspensa';

/** Mensagem (por sessão do browser) de que a conta foi encerrada pelo próprio; posta ao encerrar, pelo AuthContext ao expulsar a sessão e aqui. */
const CHAVE_ENCERRADA = 'xclusive_conta_encerrada';

/** Sessão que expirou (a renovação falhou com 401): posta pelo AuthContext; o login explica porque voltou aqui. */
const CHAVE_EXPIRADA = 'xclusive_sessao_expirada';
function lerFlagExpirada(): boolean {
  try { return lerSessao(CHAVE_EXPIRADA) === '1'; } catch { return false; }
}

function lerMensagemEncerrada(): string | null {
  try { return lerSessao(CHAVE_ENCERRADA); } catch { return null; }
}

function lerFlagSuspensa(): boolean {
  try { return lerSessao(CHAVE_SUSPENSA) === '1'; } catch { return false; }
}

/** Estado público dos registos (GET /api/registos/estado). null = não foi possível ler (o servidor decide no envio). */
async function lerRegistosAbertos(): Promise<boolean | null> {
  try {
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
    const res = await fetch(`${base}/api/registos/estado`, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const { abertos } = (await res.json()) as { abertos?: unknown };
    return typeof abertos === 'boolean' ? abertos : null;
  } catch {
    return null;
  }
}

export default function Login() {
  const { login } = useAuth();
  const { toast } = useToast();
  const [suspensa, setSuspensa] = useState<boolean>(() => lerFlagSuspensa());
  const [encerrada, setEncerrada] = useState<string | null>(() => lerMensagemEncerrada());
  const [expirada] = useState<boolean>(() => lerFlagExpirada() && !lerFlagSuspensa() && !lerMensagemEncerrada());
  useEffect(() => { if (expirada) { try { removerSessao(CHAVE_EXPIRADA); } catch { /* sem armazenamento */ } } }, [expirada]);   // o aviso mostra-se uma vez
  // false = registos fechados pelo admin (null = ainda não sabemos / não foi possível ler: mostra o link normal)
  const [registosAbertos, setRegistosAbertos] = useState<boolean | null>(null);

  useEffect(() => {
    let vivo = true;
    lerRegistosAbertos().then((a) => { if (vivo) setRegistosAbertos(a); });
    return () => { vivo = false; };
  }, []);

  useEffect(() => {
    if (!suspensa) return;
    let vivo = true;
    return () => { vivo = false; };
  }, [suspensa]);

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: '',
      password: '',
    },
  });

  const onSubmit = async (data: LoginFormValues) => {
    try {
      await login({ email: data.email, password: data.password });
      try { removerSessao(CHAVE_SUSPENSA); removerSessao(CHAVE_ENCERRADA); removerSessao(CHAVE_EXPIRADA); } catch { /* sem armazenamento */ }
    } catch (error: any) {
      // Conta encerrada (403 + codigo): aviso persistente com a mensagem do servidor, sem toast e sem sessão.
      if (error?.status === 403 && error?.data?.codigo === 'conta_encerrada' && typeof error?.data?.error === 'string') {
        try { escreverSessao(CHAVE_ENCERRADA, error.data.error); } catch { /* sem armazenamento */ }
        setEncerrada(error.data.error);
        return;
      }
      // Conta suspensa (403 + codigo): aviso persistente na página, sem toast e sem sessão.
      if (error?.status === 403 && error?.data?.codigo === 'conta_suspensa') {
        try { escreverSessao(CHAVE_SUSPENSA, '1'); } catch { /* sem armazenamento */ }
        setSuspensa(true);
        return;
      }
      toast({
        variant: 'destructive',
        title: 'Erro ao iniciar sessão',
        description: mensagemDeErro(error, 'login'),
      });
    }
  };

  return (
    <AuthSplitLayout frase="Entra na tua conta e descobre o conteúdo mais exclusivo dos teus criadores favoritos.">
          <AuthHeader titulo="Bem-vindo de volta" subtitulo="Insere os teus dados para entrares na tua conta." />

          {encerrada && (
            <div role="alert" data-testid="aviso-conta-encerrada" className="rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm text-foreground">
              {encerrada}
            </div>
          )}

          {expirada && !suspensa && !encerrada && (
            <div role="status" data-testid="aviso-sessao-expirada" className="rounded-xl border border-border bg-secondary p-4 text-sm text-foreground">
              <strong>A tua sessão expirou.</strong> Entra novamente para continuares.
            </div>
          )}

          {suspensa && (
            <div role="alert" data-testid="aviso-conta-suspensa" className="rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm text-foreground">
              <strong>A tua conta está suspensa.</strong>{' '}
              Se achas que é um engano, contacta{' '}
              <a href={`mailto:${EMAIL_CONTACTO}`} className="font-semibold text-primary underline" data-testid="aviso-suspensa-email">{EMAIL_CONTACTO}</a>
              .
            </div>
          )}

          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input placeholder="O teu email" autoComplete="username" className={CLASSE_CAMPO} {...ATRIBUTOS_EMAIL} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-center justify-between">
                      <FormLabel>Palavra-passe</FormLabel>
                      <Link href="/esqueceste-password" className="inline-flex items-center min-h-[44px] text-sm text-primary hover:underline">
                        Esqueceste a palavra-passe?
                      </Link>
                    </div>
                    <FormControl>
                      <CampoPalavraPasse placeholder="A tua palavra-passe" autoComplete="current-password" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <Button 
                type="submit" 
                className="w-full h-12 text-base font-bold bg-primary hover:bg-primary/90 text-white rounded-xl"
                disabled={form.formState.isSubmitting}
              >
                {form.formState.isSubmitting ? (
                  <><Loader2 className="mr-2 h-5 w-5 animate-spin" /> A entrar...</>
                ) : (
                  'Entrar'
                )}
              </Button>
            </form>
          </Form>

          <ContinuarComGoogle
            contexto="login"
            aoContaEncerrada={(msg) => { try { escreverSessao(CHAVE_ENCERRADA, msg); } catch { /* sem armazenamento */ } setEncerrada(msg); }}
            aoContaSuspensa={() => { try { escreverSessao(CHAVE_SUSPENSA, '1'); } catch { /* sem armazenamento */ } setSuspensa(true); }}
          />

          <AvisoConsentimento />

          {/* Contas de teste: SÓ em desenvolvimento local (removidas do build de produção) */}
          {import.meta.env.DEV && (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <div className="flex-1 h-px bg-border" />
                <span className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <FlaskConical className="w-3 h-3" /> Contas de teste
                </span>
                <div className="flex-1 h-px bg-border" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { label: 'Utilizador', email: 'fan@xclusive.ao', badge: 'pessoal' },
                  { label: 'Criador', email: 'criador@xclusive.ao', badge: 'criador ✓' },
                ].map(({ label, email, badge }) => (
                  <button
                    key={email}
                    type="button"
                    disabled={form.formState.isSubmitting}
                    onClick={async () => {
                      form.setValue('email', email);
                      form.setValue('password', 'password123');
                                            try {
                        await login({ email, password: 'password123' });
                      } catch (error: any) {
                        toast({
                          variant: 'destructive',
                          title: 'Erro ao entrar com conta de teste',
                          description: error.message || 'Verifica se a base de dados está configurada.',
                        });
                      }
                    }}
                    className="flex flex-col items-start gap-0.5 rounded-xl border border-border bg-secondary/40 hover:bg-secondary hover:border-primary/40 transition-all px-4 py-3 text-left disabled:opacity-50 disabled:cursor-not-allowed group"
                  >
                    <span className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">{label}</span>
                    <span className="text-[11px] text-muted-foreground">{badge}</span>
                  </button>
                ))}
              </div>
              <p className="text-center text-[11px] text-muted-foreground">palavra-passe: <code className="bg-secondary px-1.5 py-0.5 rounded text-foreground">password123</code></p>
            </div>
          )}

          <div className="text-center text-sm text-muted-foreground pt-4 border-t border-border">
            Ainda não tens conta?{' '}
            {registosAbertos === false ? (
              <span className="font-semibold text-foreground" data-testid="registos-fechados-login">
                Os registos estão temporariamente fechados.
              </span>
            ) : (
              <Link href="/registo" className="inline-flex items-center min-h-[44px] text-primary font-semibold hover:underline">
                Cria uma conta grátis
              </Link>
            )}
          </div>
          <div className="flex justify-center"><LinkAjuda tema="conta" /></div>
    </AuthSplitLayout>
  );
}
