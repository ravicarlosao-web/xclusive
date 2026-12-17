import { useEffect, useMemo, useState } from 'react';
import { Link } from 'wouter';
import { ChevronDown, Search } from 'lucide-react';
import { RodapeLegal } from '@/components/shared/RodapeLegal';
import { BlocoContacto } from '@/components/ajuda/BlocoContacto';
import { useAuth } from '@/contexts/AuthContext';
import { TEMAS_AJUDA, mailtoAjuda, type TemaAjuda } from '@/lib/ajuda';
import { normalizar, PERGUNTAS, PERGUNTAS_PRIORITARIAS, textoSemLigacoes, type Pergunta } from './ajuda/conteudo';
import { useFuncionalidadePrioritarias } from '@/lib/mensagensPrioritarias';
import { cn } from '@/lib/utils';

const DESCRICAO = 'Respostas sobre a tua conta, a verificação de identidade, pagamentos e carteira, subscrições, publicar, mensagens, privacidade e denúncias no Xclusive.';
const FOCO = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Texto com ligações `[texto](/rota)` → <Link>. */
function Texto({ s }: { s: string }) {
  const partes = s.split(/(\[[^\]]+\]\([^)]+\))/g);
  return <>{partes.map((p, i) => { const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p); return m ? <Link key={i} href={m[2]} className={cn('font-medium text-primary underline underline-offset-2 rounded-sm', FOCO)}>{m[1]}</Link> : <span key={i}>{p}</span>; })}</>;
}

function Item({ p, aberto, alternar }: { p: Pergunta; aberto: boolean; alternar: (id: string) => void }) {
  return (
    <li id={`p-${p.id}`} className="scroll-mt-20 border-b border-border last:border-b-0" data-testid="ajuda-pergunta">
      <h3>
        <button type="button" id={`b-${p.id}`} aria-expanded={aberto} aria-controls={`r-${p.id}`} onClick={() => alternar(p.id)}
          className={cn('flex min-h-[48px] w-full items-center justify-between gap-3 py-3 text-left text-[15px] font-semibold hover:text-primary rounded-md', FOCO)}>
          <span>{p.pergunta}</span>
          <ChevronDown className={cn('h-5 w-5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', aberto && 'rotate-180')} aria-hidden="true" />
        </button>
      </h3>
      <div id={`r-${p.id}`} role="region" aria-labelledby={`b-${p.id}`} hidden={!aberto} className="space-y-2 pb-4 text-sm leading-relaxed text-muted-foreground" data-testid="ajuda-resposta">
        {p.resposta.map((par, i) => <p key={i}><Texto s={par} /></p>)}
      </div>
    </li>
  );
}

/** /ajuda: Central de Ajuda pública (abre com ou sem sessão). Pesquisa no próprio conteúdo, acordeão acessível, contacto único por email. */
export default function Ajuda() {
  const { isAuthenticated } = useAuth();
  const [consulta, setConsulta] = useState('');
  const [abertos, setAbertos] = useState<Set<string>>(new Set());
  const [temaAtual, setTemaAtual] = useState<TemaAjuda | undefined>(undefined);

  // Título e descrição próprios (e repõe os anteriores ao sair)
  useEffect(() => {
    const titulo = document.title; document.title = 'Central de Ajuda — Xclusive';
    let meta = document.head.querySelector<HTMLMetaElement>('meta[name="description"]'); const criada = !meta;
    if (!meta) { meta = document.createElement('meta'); meta.name = 'description'; document.head.appendChild(meta); }
    const antes = meta.content; meta.content = DESCRICAO;
    return () => { document.title = titulo; if (criada) meta!.remove(); else meta!.content = antes; };
  }, []);

  // Âncoras: /ajuda#kyc leva ao tema; /ajuda#p-carregar abre e leva a essa pergunta
  useEffect(() => {
    const ir = () => {
      const h = decodeURIComponent(window.location.hash.replace(/^#/, ''));
      if (!h) return;
      if (h.startsWith('p-')) { const id = h.slice(2); setAbertos((a) => new Set(a).add(id)); }
      const tema = TEMAS_AJUDA.find((t) => t.id === h)?.id; if (tema) setTemaAtual(tema);
      window.setTimeout(() => document.getElementById(h)?.scrollIntoView({ block: 'start' }), 60);
    };
    ir(); window.addEventListener('hashchange', ir);
    return () => window.removeEventListener('hashchange', ir);
  }, []);

  const palavras = useMemo(() => normalizar(consulta).split(/\s+/).filter(Boolean), [consulta]);
  // PR 22: as respostas das mensagens prioritárias só entram com a funcionalidade ligada na plataforma (desligada: a ajuda é a de sempre)
  const comPrioritarias = useFuncionalidadePrioritarias();
  const todas = useMemo(() => (comPrioritarias ? [...PERGUNTAS, ...PERGUNTAS_PRIORITARIAS] : PERGUNTAS), [comPrioritarias]);
  const indice = useMemo(() => todas.map((p) => ({ p, texto: normalizar(`${p.pergunta} ${p.resposta.map(textoSemLigacoes).join(' ')}`) })), [todas]);
  const visiveis = useMemo(() => (palavras.length === 0 ? todas : indice.filter((x) => palavras.every((w) => x.texto.includes(w))).map((x) => x.p)), [palavras, indice, todas]);
  const alternar = (id: string) => setAbertos((a) => { const n = new Set(a); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const aPesquisar = palavras.length > 0;

  return (
    <div className="min-h-[100dvh] bg-background text-foreground" data-testid="ajuda-pagina">
      <header className="border-b border-border/50">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Link href={isAuthenticated ? '/home' : '/login'} aria-label="Xclusive" className={cn('inline-flex min-h-[44px] items-center rounded-md', FOCO)}>
            <img src="/logo.png" alt="Xclusive" className="hidden h-6 w-auto dark:block" />
            <img src="/logo-claro.png" alt="Xclusive" className="h-6 w-auto dark:hidden" />
          </Link>
          <Link href={isAuthenticated ? '/home' : '/login'} className={cn('inline-flex min-h-[44px] items-center rounded-md px-2 text-sm text-muted-foreground hover:text-primary', FOCO)}>Voltar</Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-4 py-8">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">Central de Ajuda</h1>
          <p className="mt-2 text-muted-foreground">Respostas rápidas sobre o Xclusive. Se não encontrares o que procuras, fala connosco por email.</p>
        </div>

        <div role="search">
          <label htmlFor="ajuda-pesquisa" className="mb-1.5 block text-sm font-semibold">Pesquisar na ajuda</label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <input id="ajuda-pesquisa" type="search" value={consulta} onChange={(e) => setConsulta(e.target.value)} placeholder="Ex.: palavra-passe, carregar, verificação" autoComplete="off" data-testid="ajuda-pesquisa"
              className={cn('min-h-[48px] w-full rounded-xl border border-border bg-secondary/50 pl-9 pr-3 text-base text-foreground placeholder:text-muted-foreground', FOCO)} />
          </div>
          <p role="status" aria-live="polite" className="mt-2 min-h-[1.25rem] text-sm text-muted-foreground" data-testid="ajuda-contagem">
            {aPesquisar ? (visiveis.length === 0 ? '' : visiveis.length === 1 ? '1 resposta encontrada.' : `${visiveis.length} respostas encontradas.`) : ''}
          </p>
        </div>

        {!aPesquisar && (
          <nav aria-label="Temas da ajuda" data-testid="ajuda-temas">
            <ul className="flex flex-wrap gap-2">
              {TEMAS_AJUDA.map((t) => (
                <li key={t.id}><a href={`#${t.id}`} className={cn('inline-flex min-h-[44px] items-center rounded-full border border-border bg-secondary/50 px-4 text-sm font-medium hover:border-primary/50 hover:text-primary', FOCO)}>{t.titulo}</a></li>
              ))}
            </ul>
          </nav>
        )}

        {aPesquisar && visiveis.length === 0 && (
          <div role="status" data-testid="ajuda-sem-resultados" className="rounded-2xl border border-border bg-secondary/30 p-5 text-sm">
            <p className="font-semibold">Não encontrámos nenhuma resposta para «{consulta.trim()}».</p>
            <p className="mt-1 text-muted-foreground">Tenta outras palavras ou <button type="button" onClick={() => setConsulta('')} className={cn('font-medium text-primary underline underline-offset-2 rounded-sm', FOCO)}>vê todos os temas</button>. Também nos podes escrever: está tudo em «Falar connosco», mais abaixo.</p>
          </div>
        )}

        {TEMAS_AJUDA.map((t) => {
          const itens = visiveis.filter((p) => p.tema === t.id);
          if (itens.length === 0) return null;
          return (
            <section key={t.id} id={t.id} aria-labelledby={`h-${t.id}`} className="scroll-mt-20" data-testid={`ajuda-tema-${t.id}`}>
              <h2 id={`h-${t.id}`} className="mb-2 text-xl font-bold">{t.titulo}</h2>
              <ul className="rounded-2xl border border-border bg-card px-4">
                {itens.map((p) => <Item key={p.id} p={p} aberto={aPesquisar || abertos.has(p.id)} alternar={alternar} />)}
              </ul>
              {!aPesquisar && <p className="mt-2 text-sm text-muted-foreground">Ainda com dúvidas? <a href={mailtoAjuda(t.id)} className={cn('font-medium text-primary underline underline-offset-2 rounded-sm', FOCO)} data-testid={`ajuda-email-${t.id}`}>Escreve-nos sobre «{t.titulo}»</a>.</p>}
            </section>
          );
        })}

        <BlocoContacto tema={temaAtual} />
      </main>
      <RodapeLegal className="mx-auto max-w-3xl px-4 pb-8 mt-4" />
    </div>
  );
}
