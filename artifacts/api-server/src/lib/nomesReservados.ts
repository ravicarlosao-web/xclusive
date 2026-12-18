/**
 * Nomes RESERVADOS (PR 33): impedem que alguém se faça passar pela plataforma (suporte, pagamentos, administração…).
 *
 *  • O @ (username) é IMUTÁVEL e NUNCA se liberta: contas encerradas, banidas ou apagadas continuam a ocupar o @ (decisão de produto, ver docs/deploy/pr33-arroba/LEIA-ME.md).
 *  • A comparação é por «ESQUELETO» e SÓ contra a lista abaixo (nunca contra os outros utilizadores: dois utilizadores comuns podem ter @ parecidos).
 *  • Só vale para contas NOVAS (registo normal e Google) e para o nome de apresentação quando é ALTERADO por quem não é administrador. Contas existentes não são tocadas;
 *    a criação de administradores continua a poder usar estes nomes (a resposta traz um aviso).
 *  • O nome de apresentação usa uma lista MAIS CURTA (NOMES_RESERVADOS_APRESENTACAO): só palavras de falsificação.
 *  • A mensagem ao utilizador é genérica: nunca revela a lista.
 */

/** Lista fixa (já sem sufixos/prefixos: «admin_», «_admin», «admin2» saem do esqueleto igual a «admin»). */
export const NOMES_RESERVADOS: readonly string[] = [
  "admin", "administrador", "administradora", "administracao", "xclusive", "xclusiveao", "suporte", "ajuda", "support", "help", "helpdesk", "atendimento",
  "staff", "oficial", "official", "pagamentos", "pagamento", "kursipay", "sellorapay", "moderacao", "moderador", "moderadora", "moderator", "equipa", "team",
  "seguranca", "security", "verificacao", "verificado", "verified", "sistema", "system", "root", "denuncias", "legal", "noreply",
];

/**
 * Lista MAIS CURTA para o NOME DE APRESENTAÇÃO: só palavras de falsificação (quem se faz passar pela plataforma, pela equipa ou por um selo).
 * Palavras genéricas («team», «help», «ajuda», «equipa», «legal», «security»…) ficam de fora: são nomes normais («Ana Team», «Legal Beauty») e continuam reservadas só para o @.
 */
export const NOMES_RESERVADOS_APRESENTACAO: readonly string[] = [
  "admin", "administrador", "administradora", "administracao", "xclusive", "xclusiveao", "suporte", "support", "oficial", "official", "staff",
  "moderacao", "moderador", "moderadora", "moderator", "kursipay", "sellorapay", "pagamentos", "verificacao", "verificado", "verified",
];

/** Marcas: um nome que as CONTÉM (ex.: «xclusive_suporte», «oficialkursipay») também é recusado; as palavras comuns da lista só valem quando são o nome inteiro. */
export const MARCAS: readonly string[] = ["xclusive", "kursipay", "sellorapay"];

/** Símbolos de selo de verificação (nome de apresentação): ✔ ✓ ☑ ✅ e variantes (com ou sem seletor de emoji), 🗸 🗹 e o «√» que os imita. */
const SIMBOLOS_SELO = /[\u2713\u2714\u2705\u2611\u221A\u{1F5F8}\u{1F5F9}]/u;

/** Passo a passo: minúsculas, sem acentos, «rn»→«m», «vv»→«w», 0→o, 1/i→l. */
function normalizarParecidos(t: string): string {
  return t.replace(/rn/g, "m").replace(/vv/g, "w").replace(/0/g, "o").replace(/[1i]/g, "l");
}

/** Variantes do esqueleto de UMA palavra: «sufixos/prefixos» (_ e dígitos nas pontas) tirados antes e depois de normalizar os parecidos (0→o, 1→l valem no meio e nas pontas). */
export function esqueletos(texto: string): string[] {
  const base = texto.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  const semSublinhado = (t: string) => t.replace(/_/g, "");
  const tirarPontas = (t: string) => t.replace(/^[_\d]+|[_\d]+$/g, "");
  const a = normalizarParecidos(semSublinhado(tirarPontas(base)));   // «admin_01» → «admin»
  const b = tirarPontas(normalizarParecidos(semSublinhado(base)));   // «0fficial» → «ofcial»; «adm1n» → «admln»
  return [...new Set([a, b])].filter(Boolean);
}

const RESERVADOS = new Set(NOMES_RESERVADOS.flatMap((n) => esqueletos(n)));
const RESERVADOS_APRESENTACAO = new Set(NOMES_RESERVADOS_APRESENTACAO.flatMap((n) => esqueletos(n)));
const MARCAS_ESQ = MARCAS.flatMap((n) => esqueletos(n));

const eReservada = (palavra: string, lista: Set<string> = RESERVADOS): boolean => esqueletos(palavra).some((e) => lista.has(e) || MARCAS_ESQ.some((m) => e.includes(m)));

/** @ (username) recusado no registo? (já em minúsculas ou não: o esqueleto trata disso). Só se aplica a contas NOVAS. */
export function usernameReservado(username: string): boolean {
  return eReservada(username);
}

/**
 * Nome de apresentação recusado? Palavras da lista CURTA de falsificação (cada palavra do nome e o nome todo sem separadores, pelo esqueleto) e símbolos de selo. Quem chama decide QUANDO:
 * só no registo e quando o nome é ALTERADO, e nunca para administradores.
 */
export function nomeApresentacaoRecusado(nome: string): boolean {
  if (SIMBOLOS_SELO.test(nome)) return true;
  const palavras = nome.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (palavras.some((p) => eReservada(p, RESERVADOS_APRESENTACAO))) return true;
  // letras separadas por espaços, pontos ou hífenes («x c l u s i v e», «a.d.m.i.n»): junta-se tudo e confere-se também
  const junto = palavras.join("");
  return junto.length >= 4 && junto.length <= 40 && eReservada(junto, RESERVADOS_APRESENTACAO);
}

export const MSG_USERNAME_INDISPONIVEL = "Este nome de utilizador não está disponível";
export const MSG_NOME_INDISPONIVEL = "Este nome não está disponível. Escolhe outro.";
