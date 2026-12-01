import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db, usersTable, userBlocksTable } from "@workspace/db";

/**
 * Presença «online» da criadora (ponto verde no perfil). Regras:
 *  - A atividade grava-se em users.ultimo_acesso_em NO MÁXIMO uma vez por minuto por utilizador (controlo em memória + comparação com o valor guardado, que cobre vários processos).
 *  - A escrita é fire-and-forget: nunca atrasa nem falha o pedido (qualquer erro é engolido).
 *  - online = criadora, conta ativa, «mostrar online» ligado e último acesso há menos de 3 minutos. Só se devolve este booleano; a hora nunca sai da API.
 */
export const PRESENCA = { INTERVALO_ESCRITA_MS: 60_000, JANELA_ONLINE_MS: 3 * 60_000, MAX_EM_MEMORIA: 50_000 } as const;

const ultimaEscrita = new Map<number, number>();

function limparMemoria(agora: number): void {
  if (ultimaEscrita.size <= PRESENCA.MAX_EM_MEMORIA) return;
  for (const [id, t] of ultimaEscrita) if (agora - t >= PRESENCA.INTERVALO_ESCRITA_MS) ultimaEscrita.delete(id);
}

/** Regista atividade (sem esperar). Devolve true se agendou uma escrita (para testes); nunca lança. */
export function registarAtividade(userId: number, agora: number = Date.now()): boolean {
  try {
    const anterior = ultimaEscrita.get(userId);
    if (anterior !== undefined && agora - anterior < PRESENCA.INTERVALO_ESCRITA_MS) return false;
    ultimaEscrita.set(userId, agora);
    limparMemoria(agora);
    // Só escreve se o valor guardado for nulo ou tiver mais de 1 minuto (outro processo pode já ter escrito).
    void db.update(usersTable)
      .set({ ultimoAcessoEm: sql`now()` })
      .where(and(eq(usersTable.id, userId), or(isNull(usersTable.ultimoAcessoEm), lt(usersTable.ultimoAcessoEm, sql`now() - interval '60 seconds'`))))
      .then(() => undefined, () => undefined);
    return true;
  } catch { return false; }
}

/** Só para testes: esquece o controlo em memória. */
export function _repor(): void { ultimaEscrita.clear(); }

export interface LinhaPresenca { tipoConta: string; ativo: boolean; mostrarOnline: boolean; ultimoAcessoEm: Date | null }

/** Função pura: a definição de «online». */
export function estaOnline(u: LinhaPresenca, agora: number = Date.now()): boolean {
  if (u.tipoConta !== "criador" || !u.ativo || !u.mostrarOnline || !u.ultimoAcessoEm) return false;
  const idade = agora - u.ultimoAcessoEm.getTime();
  return idade >= -PRESENCA.INTERVALO_ESCRITA_MS && idade < PRESENCA.JANELA_ONLINE_MS;
}

/** Há bloqueio entre as duas contas, em qualquer sentido? */
async function bloqueioEntre(a: number, b: number): Promise<boolean> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(userBlocksTable)
    .where(or(and(eq(userBlocksTable.blockerId, a), eq(userBlocksTable.blockedId, b)), and(eq(userBlocksTable.blockerId, b), eq(userBlocksTable.blockedId, a))));
  return (r?.n ?? 0) > 0;
}

/** O booleano «online» do perfil para ESTE visualizador: falso se a conta não é criadora, não está ativa, escondeu a presença, o perfil privado não está acessível ou há bloqueio. */
export async function onlineParaVisualizador(u: LinhaPresenca & { id: number }, viewerId: number | undefined, podeVerConteudo: boolean): Promise<boolean> {
  if (!podeVerConteudo || !estaOnline(u)) return false;
  if (viewerId && viewerId !== u.id && await bloqueioEntre(viewerId, u.id)) return false;
  return true;
}
