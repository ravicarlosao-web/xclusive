import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Checkbox } from '@/components/ui/checkbox';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { Loader2, ChevronDown } from 'lucide-react';
import { useState, useEffect } from 'react';
import { cn } from '@/lib/utils';
import { fetchLegalDocs } from './legal/useLegalDocs';
import { BlocoConsentimento } from '@/components/auth/BlocoConsentimento';
import { ContinuarComGoogle } from '@/components/auth/ContinuarComGoogle';
import { AuthSplitLayout, AuthHeader, AuthLogoMobile } from '@/components/AuthSplitLayout';
import { AvisoConsentimento } from '@/components/auth/AvisoConsentimento';
import { montarTelefone, telefoneValido } from '@/lib/telefone';
import { mensagemDeErro, TempoEsgotadoError } from '@/lib/erroApi';
import { escreverSessao, lerSessao, removerSessao } from '@/lib/armazenamento';
import { ATRIBUTOS_EMAIL, ATRIBUTOS_USERNAME, CLASSE_CAMPO, CampoPalavraPasse } from '@/components/auth/CamposAuth';

// ── Country / phone prefix config ──────────────────────────────────────────
const COUNTRIES = [
  { code: 'AO', name: 'Angola', flag: '🇦🇴', prefix: '+244', placeholder: '9xx xxx xxx' },
  { code: 'MZ', name: 'Moçambique', flag: '🇲🇿', prefix: '+258', placeholder: '8x xxx xxxx' },
  { code: 'ZA', name: 'África do Sul', flag: '🇿🇦', prefix: '+27', placeholder: '7x xxx xxxx' },
  { code: 'PT', name: 'Portugal', flag: '🇵🇹', prefix: '+351', placeholder: '9xx xxx xxx' },
  { code: 'BR', name: 'Brasil', flag: '🇧🇷', prefix: '+55', placeholder: '(xx) xxxxx-xxxx' },
  { code: 'OTHER', name: 'Outro país', flag: '🌍', prefix: '+', placeholder: 'número de telefone' },
] as const;

type CountryCode = typeof COUNTRIES[number]['code'];

// ── Zod schema ──────────────────────────────────────────────────────────────
const registerSchema = z.object({
  nomeCompleto: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres'),
  // Sem espaços nas pontas (o teclado do telemóvel acrescenta um ao autocompletar): tira-se antes de validar.
  email: z.string().trim().email('Email inválido'),
  username: z
    .string()
    .min(3, 'Username deve ter pelo menos 3 caracteres')
    .regex(/^[a-zA-Z0-9_]+$/, 'Apenas letras, números e underscores'),
  password: z.string().min(8, 'A palavra-passe deve ter pelo menos 8 caracteres'),
  dataNascimento: z.string().min(1, 'Data de nascimento é obrigatória'),
  telefone: z.string().max(32, 'Número de telefone demasiado longo').optional(),
  documentos: z.literal(true, {
    errorMap: () => ({ message: 'Tens de aceitar os documentos legais' }),
  }),
  cookies: z.literal(true, {
    errorMap: () => ({ message: 'Tens de aceitar a utilização de cookies e de armazenamento local' }),
  }),
  maioridade: z.literal(true, {
    errorMap: () => ({ message: 'Tens de declarar que tens 18 anos ou mais' }),
  }),
});

type RegisterFormValues = z.infer<typeof registerSchema>;

// ── Component ────────────────────────────────────────────────────────────────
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

/** Tempo máximo à espera do servidor ao criar a conta. */
export const TEMPO_LIMITE_REGISTO_MS = 20000;
/** Rascunho do registo: SÓ email e username, por separador (sessionStorage). NUNCA a palavra-passe nem a data de nascimento. */
const CHAVE_RASCUNHO = 'xclusive_registo_rascunho';
function lerRascunho(): { email: string; username: string } {
  try {
    const o = JSON.parse(lerSessao(CHAVE_RASCUNHO) ?? '{}') as { email?: unknown; username?: unknown };
    return { email: typeof o.email === 'string' ? o.email.slice(0, 255) : '', username: typeof o.username === 'string' ? o.username.slice(0, 50) : '' };
  } catch { return { email: '', username: '' }; }
}

export default function Register() {
  const { register } = useAuth();
  const { toast } = useToast();
  const [passwordStrength, setPasswordStrength] = useState(0);
  const [selectedCountry, setSelectedCountry] = useState<CountryCode>('AO');
  const [countryDropOpen, setCountryDropOpen] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  // Falha de envio que a pessoa pode repetir no próprio ecrã (tempo esgotado): mostra o aviso com «Tentar de novo».
  const [tempoEsgotado, setTempoEsgotado] = useState(false);
  const [tinhaTempoEsgotado, setTinhaTempoEsgotado] = useState(false);
  // Registos: 'a-carregar' (carregamento curto, sem piscar o formulário), 'abertos' ou 'fechados' (pelo admin).
  // Se o estado não puder ser lido, mostra o formulário e é o servidor que decide no envio.
  const [estadoRegistos, setEstadoRegistos] = useState<'a-carregar' | 'abertos' | 'fechados'>('a-carregar');

  useEffect(() => {
    let vivo = true;
    lerRegistosAbertos().then((a) => { if (vivo) setEstadoRegistos(a === false ? 'fechados' : 'abertos'); });
    return () => { vivo = false; };
  }, []);

  const country = COUNTRIES.find(c => c.code === selectedCountry)!;

  const form = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      nomeCompleto: '',
      ...lerRascunho(),
      password: '',
      dataNascimento: '',
      telefone: '',
    },
  });

  // Guarda só email e username (nunca a palavra-passe nem a data de nascimento) para sobreviver a atualizar a página.
  const watchEmail = form.watch('email'), watchUsername = form.watch('username');
  useEffect(() => {
    try {
      if (!watchEmail && !watchUsername) removerSessao(CHAVE_RASCUNHO);
      else escreverSessao(CHAVE_RASCUNHO, JSON.stringify({ email: watchEmail ?? '', username: watchUsername ?? '' }));
    } catch { /* sem armazenamento */ }
  }, [watchEmail, watchUsername]);

  const watchPassword = form.watch('password');
  const watchMaioridade = form.watch('maioridade');
  const watchDocumentos = form.watch('documentos');
  const watchCookies = form.watch('cookies');

  useEffect(() => {
    if (!watchPassword) { setPasswordStrength(0); return; }
    let strength = 0;
    if (watchPassword.length >= 8) strength += 1;
    if (/[A-Z]/.test(watchPassword)) strength += 1;
    if (/[0-9]/.test(watchPassword)) strength += 1;
    if (/[^A-Za-z0-9]/.test(watchPassword)) strength += 1;
    setPasswordStrength(strength);
  }, [watchPassword]);

  const strengthLabel = ['', 'Fraca', 'Razoável', 'Boa', 'Forte'];
  const strengthColors = ['', 'bg-red-500', 'bg-orange-500', 'bg-yellow-500', 'bg-green-500'];

  const onSubmit = async (data: RegisterFormValues) => {
    // Telefone (opcional): o formato internacional é validado aqui, no passo 2, para a mensagem aparecer no próprio campo.
    if (!telefoneValido(country.prefix, data.telefone)) {
      form.setError('telefone', { message: 'Número de telefone inválido. Usa só dígitos (8 a 15, com o indicativo do país).' });
      return;
    }
    try {
      // O aceite leva as versões vigentes dos documentos (lidas do servidor no momento do envio).
      const docs = await fetchLegalDocs();
      const payload: Parameters<typeof register>[0] = {
        nomeCompleto: data.nomeCompleto,
        email: data.email,
        username: data.username,
        password: data.password,
        dataNascimento: data.dataNascimento,
        pais: country.name,
        telefone: montarTelefone(country.prefix, data.telefone) ?? undefined,
        aceite: {
          termos: docs.termos.versao,
          privacidade: docs.privacidade.versao,
          conteudo: docs.conteudo.versao,
          direitosAutor: docs.direitosAutor.versao,
          reembolsos: docs.reembolsos.versao,
          cookies: true,
          maioridade: true,
        },
      };
      // Limite de tempo: passado o prazo o pedido é cancelado e a pessoa pode tentar de novo (em vez de ficar em «A criar…» para sempre).
      const ctl = new AbortController();
      let esgotou = false;
      const relogio = window.setTimeout(() => { esgotou = true; ctl.abort(); }, TEMPO_LIMITE_REGISTO_MS);
      try {
        setTempoEsgotado(false);
        await register(payload, { signal: ctl.signal });
        try { removerSessao(CHAVE_RASCUNHO); } catch { /* sem armazenamento */ }
      } catch (e) {
        throw esgotou ? new TempoEsgotadoError() : e;
      } finally {
        window.clearTimeout(relogio);
      }
    } catch (error: any) {
      // Fechados entretanto (403 registos_fechados): mostra o mesmo aviso, sem toast de erro.
      if (error?.status === 403 && error?.data?.codigo === 'registos_fechados') {
        setEstadoRegistos('fechados');
        return;
      }
      if (error instanceof TempoEsgotadoError) { setTempoEsgotado(true); setTinhaTempoEsgotado(true); return; }
      // Depois de um tempo esgotado o pedido pode ter chegado ao servidor: um «email indisponível» passa a explicar isso.
      const jaExiste = error?.status === 409 && error?.data?.codigo === 'email_indisponivel';
      toast({
        variant: 'destructive',
        title: 'Erro ao criar conta',
        description: jaExiste && tinhaTempoEsgotado ? 'A tua conta pode já ter sido criada no pedido anterior. Tenta entrar com este email e a tua palavra-passe.' : mensagemDeErro(error),
      });
    }
  };

  // Validate step 1 fields before going to step 2
  const goToStep2 = async () => {
    const valid = await form.trigger(['nomeCompleto', 'username', 'dataNascimento', 'email', 'password']);
    if (valid) setStep(2);
  };

  return (
    <AuthSplitLayout frase="Junta-te à comunidade mais exclusiva de Angola." centroFixo>
        {estadoRegistos === 'a-carregar' && (
          <>
            <AuthLogoMobile />
            <div className="flex items-center justify-center py-16" data-testid="registos-a-carregar" aria-busy="true">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          </>
        )}

        {estadoRegistos === 'fechados' && (
          <div className="text-center lg:text-left space-y-5 py-4" data-testid="registos-fechados">
            <AuthLogoMobile />
            <h1 className="text-3xl font-bold tracking-tight text-foreground">Registos fechados</h1>
            <p className="text-muted-foreground text-sm" role="alert">
              Os registos estão fechados de momento. Volta a tentar mais tarde.
            </p>
            <Link href="/login">
              <Button className="w-full h-12 font-bold rounded-xl" data-testid="registos-fechados-login">Ir para o login</Button>
            </Link>
          </div>
        )}

        {estadoRegistos === 'abertos' && (<>
        {/* Header */}
        <AuthHeader titulo="Cria a tua conta" subtitulo="Junta-te à comunidade mais exclusiva de Angola." />

        {/* Step indicator */}
        <div className="flex items-center gap-2">
          {[1, 2].map(s => (
            <div key={s} className={cn('h-1.5 flex-1 rounded-full transition-all', s <= step ? 'bg-primary' : 'bg-secondary')} />
          ))}
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">

            {/* ── STEP 1: Basic info ── */}
            {step === 1 && (
              <>
                <FormField control={form.control} name="nomeCompleto" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Nome Completo</FormLabel>
                    <FormControl>
                      <Input placeholder="O teu nome completo" autoComplete="name" className={CLASSE_CAMPO} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )} />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <FormField control={form.control} name="username" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Username</FormLabel>
                      <FormControl>
                        <Input placeholder="@username" className={CLASSE_CAMPO} {...ATRIBUTOS_USERNAME} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />

                  <FormField control={form.control} name="dataNascimento" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Data de Nascimento</FormLabel>
                      <FormControl>
                        <Input type="date" autoComplete="bday" className={`${CLASSE_CAMPO} block w-full text-foreground`} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>

                <FormField control={form.control} name="email" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input placeholder="o.teu@email.com" autoComplete="email" className={CLASSE_CAMPO} {...ATRIBUTOS_EMAIL} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )} />

                <FormField control={form.control} name="password" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Palavra-passe</FormLabel>
                    <FormControl>
                      <CampoPalavraPasse placeholder="Cria uma palavra-passe segura" autoComplete="new-password" {...field} />
                    </FormControl>
                    {watchPassword && (
                      <>
                        <div className="flex items-center gap-1 mt-2 h-1.5">
                          {[1, 2, 3, 4].map((level) => (
                            <div key={level} className={cn(
                              'flex-1 h-full rounded-full transition-colors',
                              passwordStrength >= level ? strengthColors[passwordStrength] : 'bg-secondary'
                            )} />
                          ))}
                        </div>
                        <p className="text-xs text-muted-foreground mt-1">{strengthLabel[passwordStrength]}</p>
                      </>
                    )}
                    <FormMessage />
                  </FormItem>
                )} />

                <Button
                  type="button"
                  onClick={goToStep2}
                  className="w-full h-12 text-base font-bold bg-primary hover:bg-primary/90 text-white rounded-xl mt-2"
                >
                  Continuar
                </Button>
              </>
            )}

            {/* ── STEP 2: Country, phone, account type ── */}
            {step === 2 && (
              <>
                {/* Country selector */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium">País</label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setCountryDropOpen(o => !o)}
                      className="w-full flex items-center justify-between gap-3 h-12 px-3 rounded-lg bg-secondary/50 border border-input text-sm hover:bg-secondary transition-colors"
                    >
                      <span className="flex items-center gap-2">
                        <span className="text-lg">{country.flag}</span>
                        <span>{country.name}</span>
                      </span>
                      <ChevronDown className={cn('w-4 h-4 text-muted-foreground transition-transform', countryDropOpen && 'rotate-180')} />
                    </button>

                    {countryDropOpen && (
                      <div className="absolute z-50 top-full mt-1 w-full bg-card border border-border rounded-xl shadow-2xl overflow-hidden">
                        {COUNTRIES.map(c => (
                          <button
                            key={c.code}
                            type="button"
                            onClick={() => { setSelectedCountry(c.code); setCountryDropOpen(false); }}
                            className={cn(
                              'w-full flex items-center gap-3 px-4 min-h-[44px] text-sm text-left hover:bg-secondary transition-colors',
                              selectedCountry === c.code && 'bg-primary/10 text-primary'
                            )}
                          >
                            <span className="text-lg">{c.flag}</span>
                            <span>{c.name}</span>
                            <span className="ml-auto text-muted-foreground text-xs">{c.prefix}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Phone number */}
                <FormField control={form.control} name="telefone" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Telefone <span className="text-muted-foreground font-normal">(opcional)</span></FormLabel>
                    <FormControl>
                      <div className="flex gap-2">
                        <div className="flex items-center h-12 px-3 rounded-lg bg-secondary/50 border border-input text-sm shrink-0 text-muted-foreground gap-1.5">
                          <span>{country.flag}</span>
                          <span>{country.prefix}</span>
                        </div>
                        <Input
                          type="tel"
                          placeholder={country.placeholder}
                          autoComplete="tel-national"
                          className={`${CLASSE_CAMPO} flex-1`}
                          {...field}
                        />
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )} />

                <BlocoConsentimento control={form.control} />

                {tempoEsgotado && (
                  <div role="alert" data-testid="registo-timeout" className="rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm space-y-3">
                    <p>O servidor está a demorar a responder. Verifica a ligação e tenta novamente.</p>
                    <Button type="button" variant="outline" className="w-full h-12" onClick={() => { void form.handleSubmit(onSubmit)(); }} disabled={form.formState.isSubmitting} data-testid="registo-tentar-de-novo">Tentar de novo</Button>
                  </div>
                )}

                <div className="flex gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setStep(1)}
                    className="flex-1 h-12 font-semibold rounded-xl border-border"
                  >
                    Voltar
                  </Button>
                  <Button
                    type="submit"
                    className="flex-1 h-12 text-base font-bold bg-primary hover:bg-primary/90 text-white rounded-xl"
                    disabled={form.formState.isSubmitting || watchDocumentos !== true || watchCookies !== true || watchMaioridade !== true}
                  >
                    {form.formState.isSubmitting ? (
                      <><Loader2 className="mr-2 h-5 w-5 animate-spin" /> A criar...</>
                    ) : 'Criar conta'}
                  </Button>
                </div>
              </>
            )}
          </form>
        </Form>

        {step === 1 && <ContinuarComGoogle contexto="registo" />}

        <AvisoConsentimento />

        <div className="text-center text-sm text-muted-foreground pt-4 border-t border-border">
          Já tens conta?{' '}
          <Link href="/login" className="inline-flex items-center min-h-[44px] text-primary font-semibold hover:underline">
            Entra aqui
          </Link>
        </div>
        {/* Área segura do ecrã (barra inferior do telemóvel) */}
        <div aria-hidden className="h-[env(safe-area-inset-bottom)]" />
        </>)}
    </AuthSplitLayout>
  );
}
