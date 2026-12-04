import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PLACEHOLDER_REDE, REDE_ENTRADA_MAX, REDES_SOCIAIS, type RedeId } from '@/lib/redesSociais';

export type ValoresRedes = Record<RedeId, string>;
export type ErrosRedes = Partial<Record<RedeId, string>>;

/** Um campo por rede (só criadoras): «Cola o link ou escreve @utilizador», erro por campo; vazio = remover a rede. O servidor valida e normaliza ao gravar. */
export function RedesSociaisCampos({ valores, erros, onChange, desativado }: { valores: ValoresRedes; erros: ErrosRedes; onChange: (rede: RedeId, valor: string) => void; desativado?: boolean }) {
  return (
    <fieldset className="space-y-4" data-testid="redes-campos">
      <legend className="mb-1 text-sm font-semibold text-foreground">Redes sociais</legend>
      <p className="text-xs text-muted-foreground">Aparecem como botões no teu perfil público. Deixa em branco para remover uma rede.</p>
      {REDES_SOCIAIS.map(({ id, nome, Icone }) => {
        const campo = `campo-rede-${id}`, erro = erros[id];
        return (
          <div key={id}>
            <Label htmlFor={campo} className="mb-2 flex items-center gap-2 text-muted-foreground"><Icone className="h-4 w-4" aria-hidden="true" />{nome}</Label>
            <Input id={campo} data-testid={campo} value={valores[id]} maxLength={REDE_ENTRADA_MAX} disabled={desativado} autoComplete="off" spellCheck={false} placeholder={PLACEHOLDER_REDE}
              aria-invalid={!!erro} aria-describedby={erro ? `${campo}-erro` : undefined} onChange={(e) => onChange(id, e.target.value)} className="bg-secondary/50 h-11" />
            {erro && <p id={`${campo}-erro`} role="alert" data-testid={`${campo}-erro`} className="mt-1 text-sm text-destructive">{erro}</p>}
          </div>
        );
      })}
    </fieldset>
  );
}
