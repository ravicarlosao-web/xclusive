import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useSearch } from '@workspace/api-client-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';

export interface ParceiraEscolhida { id: number; username: string; nomeExibicao: string; avatarUrl: string | null }

/**
 * Procura de criadoras verificadas para convidar. A pesquisa do site só devolve criadoras verificadas e ativas (e nunca a própria conta aqui); se alguma tiver os convites
 * desligados o servidor diz-o ao enviar (LACUNA: a pesquisa não traz essa definição). Mostra a escolhida com «Trocar».
 */
export function EscolhaParceira({ escolhida, onEscolher, disabled = false }: { escolhida: ParceiraEscolhida | null; onEscolher: (p: ParceiraEscolhida | null) => void; disabled?: boolean }) {
  const { user } = useAuth();
  const [texto, setTexto] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(texto.trim().replace(/^@/, '')), 300); return () => clearTimeout(t); }, [texto]);
  const r = useSearch({ q, type: 'accounts' }, { query: { enabled: q.length >= 2 && !escolhida, retry: false, staleTime: 30_000 } as never });
  const contas = (r.data?.accounts ?? []).filter((a) => a.tipoConta === 'criador' && a.verificado && a.username !== user?.username);

  if (escolhida) {
    return (
      <div className="flex min-h-11 items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 p-2" data-testid="colab-parceira-escolhida">
        <Avatar className="h-9 w-9 shrink-0"><AvatarImage src={escolhida.avatarUrl ?? ''} /><AvatarFallback>{escolhida.username[0]?.toUpperCase()}</AvatarFallback></Avatar>
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{escolhida.nomeExibicao}</p><p className="truncate text-xs text-muted-foreground">@{escolhida.username}</p></div>
        <button type="button" disabled={disabled} onClick={() => { onEscolher(null); setTexto(''); }} aria-label={`Tirar @${escolhida.username} do convite`} data-testid="colab-parceira-tirar"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="h-4 w-4" aria-hidden="true" /></button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input value={texto} onChange={(e) => setTexto(e.target.value)} disabled={disabled} placeholder="Procura uma criadora pelo nome ou @utilizador" aria-label="Procurar criadora para convidar" data-testid="colab-procura"
          autoComplete="off" className="min-h-11 rounded-xl bg-secondary/50 pl-9 text-base" />
      </div>
      {q.length >= 2 && r.isLoading && <p className="text-xs text-muted-foreground" role="status">A procurar…</p>}
      {q.length >= 2 && r.isSuccess && contas.length === 0 && <p className="text-xs text-muted-foreground" data-testid="colab-procura-vazia">Não encontrámos nenhuma criadora verificada com esse nome.</p>}
      {contas.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border" data-testid="colab-resultados">
          {contas.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => onEscolher({ id: a.id, username: a.username, nomeExibicao: a.nomeExibicao || a.username, avatarUrl: a.avatarUrl ?? null })} data-testid="colab-resultado"
                className="flex min-h-11 w-full items-center gap-3 p-2 text-left hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <Avatar className="h-9 w-9 shrink-0"><AvatarImage src={a.avatarUrl ?? ''} /><AvatarFallback>{a.username[0]?.toUpperCase()}</AvatarFallback></Avatar>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{a.nomeExibicao || a.username}</span><span className="block truncate text-xs text-muted-foreground">@{a.username}</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
