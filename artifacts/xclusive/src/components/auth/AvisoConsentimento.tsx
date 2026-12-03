import { Link } from 'wouter';

/** Frase de aviso dos ecrãs de login e de registo (único texto de aviso desses ecrãs). As duas ligações são do site e abrem no mesmo separador. */
export function AvisoConsentimento() {
  return (
    <p data-testid="aviso-consentimento" className="text-xs leading-6 text-center text-muted-foreground">
      Ao fazer login e usar a xclusive, você concorda com os nossos{' '}
      <Link href="/termos" data-testid="aviso-termos" className="py-[4px] text-primary underline underline-offset-2">termos de serviços</Link>{' '}
      e{' '}
      <Link href="/privacidade" data-testid="aviso-privacidade" className="py-[4px] text-primary underline underline-offset-2">política de privacidade</Link>{' '}
      e confirma que tem pelo menos 18 anos.
    </p>
  );
}
