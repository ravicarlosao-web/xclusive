/**
 * Redes sociais da criadora (perfil público). A lista de redes permitidas vive SÓ aqui (para acrescentar uma, acrescenta-se uma entrada em REDES).
 *
 * A criadora cola o link OU escreve @utilizador. O SERVIDOR normaliza e guarda só a forma canónica, sem «https://» (users.redes_sociais, jsonb {rede: "instagram.com/ana"}):
 *   instagram → instagram.com/<utilizador>        tiktok → tiktok.com/@<utilizador>      youtube → youtube.com/@<canal> ou youtube.com/channel/<id>
 *   snapchat  → snapchat.com/add/<utilizador>     x → x.com/<utilizador> (twitter.com e mobile.twitter.com são convertidos para x.com)
 * Só https (um link sem esquema é lido como https), só estes domínios (sem encurtadores, sem credenciais, sem porta, sem outros esquemas), utilizador só com os
 * carateres válidos da rede, tamanho máximo. O que sair daqui nunca volta a ser lido do que a pessoa escreveu: a leitura (redesPublicas) revalida o que está guardado.
 */
export type RedeId = "instagram" | "tiktok" | "youtube" | "snapchat" | "x";

interface DefRede {
  id: RedeId;
  nome: string;
  /** Domínios aceites (em minúsculas, sem porta). O primeiro é o canónico. */
  dominios: readonly string[];
  /** Domínio canónico a guardar. */
  canonico: string;
  /** Exemplo para as mensagens de erro. */
  exemplo: string;
  /** Lê o caminho (já sem query nem #, segmentos não vazios) ou o @utilizador e devolve o resto canónico (depois do domínio) ou null. */
  ler(segmentos: string[], arroba: string | null): string | null;
}

/** Tamanho máximo do que a pessoa cola/escreve e do valor canónico guardado. */
export const REDE_ENTRADA_MAX = 200;
export const REDE_CANONICO_MAX = 100;

const RESERVADOS_X = new Set(["home", "i", "intent", "share", "search", "explore", "settings", "messages", "notifications", "compose", "login", "signup", "tos", "privacy", "hashtag", "about", "download", "jobs", "oauth", "account"]);
const RESERVADOS_INSTAGRAM = new Set(["p", "reel", "reels", "tv", "stories", "explore", "accounts", "direct", "about", "legal", "web", "developer", "directory", "challenge", "static", "oauth"]);
const RESERVADOS_SNAPCHAT = new Set(["add", "spotlight", "discover", "lens", "lenses", "stories", "story", "download", "login"]);

const reInstagram = /^(?!\.)(?!.*\.$)(?!.*\.\.)[a-z0-9._]{1,30}$/;
const reTiktok = /^(?!\.)(?!.*\.$)[a-z0-9._]{2,24}$/;
const reYoutubeHandle = /^[a-z0-9._-]{3,30}$/;
const reYoutubeCanal = /^UC[A-Za-z0-9_-]{22}$/;
const reSnapchat = /^[a-z][a-z0-9._-]{1,13}[a-z0-9]$/;   // 3–15, começa por letra, acaba em letra/número
const reX = /^[a-z0-9_]{1,15}$/;

export const REDES: readonly DefRede[] = [
  {
    id: "instagram", nome: "Instagram", dominios: ["instagram.com", "www.instagram.com", "m.instagram.com"], canonico: "instagram.com", exemplo: "https://instagram.com/o_teu_utilizador",
    ler(seg, arroba) {
      const u = (arroba !== null ? arroba.replace(/^@/, "") : seg.length === 1 ? seg[0] : "").toLowerCase();
      return seg.length <= 1 && reInstagram.test(u) && !RESERVADOS_INSTAGRAM.has(u) ? u : null;
    },
  },
  {
    id: "tiktok", nome: "TikTok", dominios: ["tiktok.com", "www.tiktok.com", "m.tiktok.com"], canonico: "tiktok.com", exemplo: "https://tiktok.com/@o_teu_utilizador",
    ler(seg, arroba) {
      const bruto = arroba ?? (seg.length === 1 ? seg[0] : "");
      if (!bruto.startsWith("@")) return null;
      const u = bruto.slice(1).toLowerCase();
      return seg.length <= 1 && reTiktok.test(u) ? `@${u}` : null;
    },
  },
  {
    id: "youtube", nome: "YouTube", dominios: ["youtube.com", "www.youtube.com", "m.youtube.com"], canonico: "youtube.com", exemplo: "https://youtube.com/@o_teu_canal",
    ler(seg, arroba) {
      if (arroba !== null) { const h = arroba.slice(1).toLowerCase(); return reYoutubeHandle.test(h) ? `@${h}` : null; }
      if (seg.length === 1 && seg[0].startsWith("@")) { const h = seg[0].slice(1).toLowerCase(); return reYoutubeHandle.test(h) ? `@${h}` : null; }
      if (seg.length === 2 && seg[0].toLowerCase() === "channel" && reYoutubeCanal.test(seg[1])) return `channel/${seg[1]}`;
      return null;
    },
  },
  {
    id: "snapchat", nome: "Snapchat", dominios: ["snapchat.com", "www.snapchat.com"], canonico: "snapchat.com", exemplo: "https://snapchat.com/add/o_teu_utilizador",
    ler(seg, arroba) {
      let u: string | null = null;
      if (arroba !== null) u = arroba.slice(1);
      else if (seg.length === 2 && seg[0].toLowerCase() === "add") u = seg[1];
      if (u === null) return null;
      u = u.toLowerCase();
      return reSnapchat.test(u) && !RESERVADOS_SNAPCHAT.has(u) ? `add/${u}` : null;
    },
  },
  {
    id: "x", nome: "X", dominios: ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"], canonico: "x.com", exemplo: "https://x.com/o_teu_utilizador",
    ler(seg, arroba) {
      const u = (arroba !== null ? arroba.replace(/^@/, "") : seg.length === 1 ? seg[0] : "").toLowerCase();
      return seg.length <= 1 && reX.test(u) && !RESERVADOS_X.has(u) ? u : null;
    },
  },
] as const;

export const REDE_IDS: readonly RedeId[] = REDES.map((r) => r.id);
const porId = new Map<string, DefRede>(REDES.map((r) => [r.id, r]));
export const ehRedeId = (s: string): s is RedeId => porId.has(s);
export const nomeDaRede = (id: RedeId): string => porId.get(id)!.nome;

export type ResultadoRede = { ok: true; canonico: string } | { ok: false; erro: string };

const msgFormato = (d: DefRede) => `O link do ${d.nome} não é válido. Cola o link do teu perfil (por exemplo ${d.exemplo}) ou escreve @utilizador.`;

/** Normaliza o que a pessoa colou/escreveu para a forma canónica (sem «https://»), ou devolve o erro em pt-AO. Só valida; nunca contacta a rede. */
export function normalizarRede(rede: RedeId, entrada: unknown): ResultadoRede {
  const d = porId.get(rede);
  if (!d) return { ok: false, erro: "Rede social não suportada." };
  if (typeof entrada !== "string") return { ok: false, erro: msgFormato(d) };
  const texto = entrada.trim();
  if (texto === "") return { ok: false, erro: msgFormato(d) };
  if (texto.length > REDE_ENTRADA_MAX) return { ok: false, erro: `O link do ${d.nome} é demasiado longo (máximo ${REDE_ENTRADA_MAX} caracteres).` };
  // Só ASCII visível: sem espaços, controlos, bidi, unicode (evita homógrafos e caracteres invisíveis).
  if (!/^[\x21-\x7e]+$/.test(texto)) return { ok: false, erro: msgFormato(d) };

  let valor: string | null = null;
  if (texto.startsWith("@")) {
    valor = d.ler([], texto);
  } else {
    // Esquema explícito (javascript:, data:, http:, ftp:, mailto:…): só https é aceite. «//host» (relativo ao protocolo) também não.
    const esq = /^([a-z][a-z0-9+.-]*):/i.exec(texto);
    if (esq && esq[1].toLowerCase() !== "https") return { ok: false, erro: esq[1].toLowerCase() === "http" ? `O link do ${d.nome} tem de começar por https://.` : msgFormato(d) };
    if (texto.startsWith("//") || texto.startsWith("\\")) return { ok: false, erro: msgFormato(d) };
    let url: URL;
    try { url = new URL(esq ? texto : `https://${texto}`); } catch { return { ok: false, erro: msgFormato(d) }; }
    // Sem credenciais, sem porta, e só os domínios da rede (nada de encurtadores nem de outros sites). O WHATWG URL já passou o host a minúsculas e a ASCII.
    if (url.protocol !== "https:" || url.username || url.password || url.port || !d.dominios.includes(url.hostname)) return { ok: false, erro: msgFormato(d) };
    if (texto.includes("%") || texto.includes("\\")) return { ok: false, erro: msgFormato(d) };
    const segmentos = url.pathname.split("/").filter((s) => s !== "");
    valor = segmentos.length === 0 ? null : d.ler(segmentos, null);
  }
  if (valor === null) return { ok: false, erro: msgFormato(d) };
  const canonico = `${d.canonico}/${valor}`;
  if (canonico.length > REDE_CANONICO_MAX) return { ok: false, erro: `O link do ${d.nome} é demasiado longo.` };
  return { ok: true, canonico };
}

export interface RedeSocial { rede: RedeId; nome: string; url: string }

/** Valida o objeto de redes de um pedido: devolve as alterações (rede → canónico ou null para remover) ou os erros POR CAMPO. Chaves desconhecidas são erro. */
export function validarRedes(entrada: Record<string, unknown>): { ok: true; alteracoes: Partial<Record<RedeId, string | null>> } | { ok: false; erros: Record<string, string> } {
  const erros: Record<string, string> = {};
  const alteracoes: Partial<Record<RedeId, string | null>> = {};
  for (const [k, v] of Object.entries(entrada)) {
    if (!ehRedeId(k)) { erros[k.slice(0, 40)] = "Rede social não suportada."; continue; }
    if (v === null || (typeof v === "string" && v.trim() === "")) { alteracoes[k] = null; continue; }   // vazio = remover
    const r = normalizarRede(k, v);
    if (r.ok) alteracoes[k] = r.canonico; else erros[k] = r.erro;
  }
  return Object.keys(erros).length > 0 ? { ok: false, erros } : { ok: true, alteracoes };
}

/** Junta as alterações ao que está guardado (o que não vem no pedido mantém-se; null remove). */
export function aplicarAlteracoes(atual: unknown, alteracoes: Partial<Record<RedeId, string | null>>): Record<string, string> {
  const base: Record<string, string> = {};
  if (atual && typeof atual === "object" && !Array.isArray(atual)) for (const [k, v] of Object.entries(atual as Record<string, unknown>)) if (typeof v === "string") base[k] = v;
  for (const [k, v] of Object.entries(alteracoes)) { if (v === null) delete base[k]; else if (typeof v === "string") base[k] = v; }
  return base;
}

/**
 * Redes de um perfil para a resposta da API (público e próprio): SÓ criadoras e só as que ainda passam na validação (o que está na BD é revalidado:
 * uma linha alterada à mão com um domínio estranho nunca sai). Ordem fixa (a de REDES). A URL é sempre https://<canónico>.
 */
export function redesPublicas(user: { tipoConta?: string | null; redesSociais?: unknown }): RedeSocial[] {
  if (user.tipoConta !== "criador") return [];
  const guardado = user.redesSociais;
  if (!guardado || typeof guardado !== "object" || Array.isArray(guardado)) return [];
  const out: RedeSocial[] = [];
  for (const d of REDES) {
    const v = (guardado as Record<string, unknown>)[d.id];
    if (typeof v !== "string") continue;
    const r = normalizarRede(d.id, v);   // a forma canónica passa como link (sem esquema)
    if (r.ok && r.canonico === v) out.push({ rede: d.id, nome: d.nome, url: `https://${r.canonico}` });
  }
  return out;
}
