import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * PR 27 — Painel «Colaborações» do admin (SÓ LEITURA). Nada aqui escreve, nem toca no dinheiro: lê `colaboracoes`, `posts`, `purchases` e `notifications`.
 *
 * Dinheiro de uma colaboração (purchases com colab_id): por cada venda há DUAS linhas (a da autora e a da parceira, ligadas por colab_origem_id; colab_parceira = true na da parceira).
 * Cada linha guarda a PARTE dela (valor e comissão): a soma das duas é o que o comprador pagou e a comissão da plataforma, cada uma UMA vez. Por isso:
 *   • o que o comprador pagou  = sum(valor) das linhas (não se soma `valorPagoSql` a todas: contaria a venda duas vezes);
 *   • nº de vendas             = nº de linhas com colab_parceira = false (uma por venda);
 *   • ganho de cada criadora   = sum(valor − comissao) das linhas dela.
 */
export const ESTADOS_COLAB_ADMIN = ["pendente", "ativa", "recusada", "expirada", "cancelada", "terminada"] as const;

const linhasDe = (r: unknown): Record<string, any>[] => ((r as { rows?: Record<string, any>[] }).rows ?? []) as Record<string, any>[];
const num = (v: unknown): number => Number(v ?? 0);

const BASE_SELECT = sql`
  SELECT c.id, c.estado, c.percentagem, c.convidado_em, c.expira_em, c.aceite_em, c.respondido_em, c.terminada_em, c.motivo_fim, c.terminada_por,
    c.autora_id, ua.username AS autora_username, ua.nome_exibicao AS autora_nome,
    c.parceira_id, up.username AS parceira_username, up.nome_exibicao AS parceira_nome,
    c.post_id, p.legenda AS post_legenda, p.tipo AS post_tipo, p.exclusivo AS post_exclusivo, p.preco_desbloqueio AS post_preco, p.mais18 AS post_mais18,
    p.estado AS post_estado, p.retirado_em AS post_retirado_em, p.retirado_motivo AS post_retirado_motivo, p.retirado_por AS post_retirado_por,
    (SELECT u.username FROM users u WHERE u.id = p.retirado_por) AS post_retirado_por_username,
    coalesce(t.vendas, 0) AS vendas, coalesce(t.vendido, 0) AS vendido, coalesce(t.comissao, 0) AS comissao,
    coalesce(t.ganho_autora, 0) AS ganho_autora, coalesce(t.ganho_parceira, 0) AS ganho_parceira
  FROM colaboracoes c
  JOIN users ua ON ua.id = c.autora_id
  JOIN users up ON up.id = c.parceira_id
  LEFT JOIN posts p ON p.id = c.post_id
  LEFT JOIN (SELECT pu.colab_id, count(*) FILTER (WHERE NOT pu.colab_parceira)::int AS vendas, sum(pu.valor)::numeric(14,2) AS vendido, sum(pu.comissao)::numeric(14,2) AS comissao,
      sum(pu.valor - pu.comissao) FILTER (WHERE NOT pu.colab_parceira)::numeric(14,2) AS ganho_autora, sum(pu.valor - pu.comissao) FILTER (WHERE pu.colab_parceira)::numeric(14,2) AS ganho_parceira
    FROM purchases pu WHERE pu.colab_id IS NOT NULL GROUP BY pu.colab_id) t ON t.colab_id = c.id`;

function formatar(r: Record<string, any>) {
  return {
    id: r.id as number,
    estado: r.estado as string,
    percentagem: num(r.percentagem),
    convidadoEm: r.convidado_em, expiraEm: r.expira_em, aceiteEm: r.aceite_em ?? null, respondidoEm: r.respondido_em ?? null, terminadaEm: r.terminada_em ?? null,
    motivoFim: r.motivo_fim ?? null,
    autora: { id: r.autora_id as number, username: r.autora_username as string, nomeExibicao: r.autora_nome as string },
    parceira: { id: r.parceira_id as number, username: r.parceira_username as string, nomeExibicao: r.parceira_nome as string },
    post: r.post_id === null ? null : {
      id: r.post_id as number, legenda: r.post_legenda ? String(r.post_legenda).slice(0, 200) : null, tipo: r.post_tipo as string, exclusivo: !!r.post_exclusivo,
      precoDesbloqueio: r.post_preco === null || r.post_preco === undefined ? null : num(r.post_preco), mais18: !!r.post_mais18, estado: r.post_estado as string,
      retiradoEm: r.post_retirado_em ?? null, retiradoMotivo: r.post_retirado_motivo ?? null, retiradoPor: r.post_retirado_por_username ?? null,
    },
    dinheiro: {
      vendas: num(r.vendas), vendido: num(r.vendido), comissao: num(r.comissao), ganhoAutora: num(r.ganho_autora), ganhoParceira: num(r.ganho_parceira),
    },
  };
}

export async function listarColaboracoes(o: { estado?: string; q?: string; limite: number; deslocamento: number }) {
  const q = (o.q ?? "").trim().replace(/^@/, "").slice(0, 60);
  const padrao = `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
  const filtros = sql`WHERE true
    ${o.estado ? sql`AND c.estado = ${o.estado}` : sql``}
    ${q ? sql`AND (ua.username ILIKE ${padrao} OR up.username ILIKE ${padrao})` : sql``}`;
  const linhas = linhasDe(await db.execute(sql`SELECT * FROM (${BASE_SELECT}) x WHERE x.id IN (
      SELECT c.id FROM colaboracoes c JOIN users ua ON ua.id = c.autora_id JOIN users up ON up.id = c.parceira_id ${filtros} ORDER BY c.id DESC LIMIT ${o.limite} OFFSET ${o.deslocamento}) ORDER BY x.id DESC`));
  const [tot] = linhasDe(await db.execute(sql`SELECT count(*)::int AS n FROM colaboracoes c JOIN users ua ON ua.id = c.autora_id JOIN users up ON up.id = c.parceira_id ${filtros}`));
  const porEstado = Object.fromEntries(ESTADOS_COLAB_ADMIN.map((e) => [e, 0])) as Record<string, number>;
  for (const l of linhasDe(await db.execute(sql`SELECT estado, count(*)::int AS n FROM colaboracoes GROUP BY estado`))) porEstado[l.estado] = num(l.n);
  return { itens: linhas.map(formatar), total: num(tot?.n), porEstado };
}

export async function detalheColaboracao(id: number) {
  const [r] = linhasDe(await db.execute(sql`SELECT * FROM (${BASE_SELECT}) x WHERE x.id = ${id}`));
  if (!r) return null;
  const base = formatar(r);
  // Uma venda = as duas linhas ligadas (a da autora e a da parceira): o que o comprador pagou é a soma das duas, contada UMA vez.
  const vendas = linhasDe(await db.execute(sql`
    SELECT a.id AS linha_autora, b.id AS linha_parceira, a.tipo, a.criado_em, a.comprador_id, (SELECT u.username FROM users u WHERE u.id = a.comprador_id) AS comprador,
      (a.valor + coalesce(b.valor, 0))::numeric(14,2) AS pago, (a.comissao + coalesce(b.comissao, 0))::numeric(14,2) AS comissao,
      (a.valor - a.comissao)::numeric(14,2) AS liquido_autora, coalesce(b.valor - b.comissao, 0)::numeric(14,2) AS liquido_parceira
    FROM purchases a LEFT JOIN purchases b ON b.colab_origem_id = a.id
    WHERE a.colab_id = ${id} AND NOT a.colab_parceira ORDER BY a.id DESC LIMIT 100`)).map((v) => ({
    linhaAutora: v.linha_autora as number, linhaParceira: (v.linha_parceira ?? null) as number | null, tipo: v.tipo as string, criadoEm: v.criado_em, comprador: (v.comprador ?? null) as string | null,
    pago: num(v.pago), comissao: num(v.comissao), liquidoAutora: num(v.liquido_autora), liquidoParceira: num(v.liquido_parceira),
  }));
  const notificacoes = linhasDe(await db.execute(sql`
    SELECT n.tipo, n.criado_em, n.mensagem, (SELECT u.username FROM users u WHERE u.id = n.destinatario_id) AS destinatario
    FROM notifications n WHERE n.alvo_id = ${id} AND n.tipo::text LIKE 'colab\\_%' ORDER BY n.id DESC LIMIT 50`)).map((n) => ({ tipo: n.tipo as string, criadoEm: n.criado_em, destinatario: (n.destinatario ?? null) as string | null, mensagem: (n.mensagem ?? null) as string | null }));
  const historico = linhasDe(await db.execute(sql`
    SELECT l.action, l.criado_em, (SELECT u.username FROM users u WHERE u.id = l.admin_id) AS quem
    FROM audit_log l WHERE l.target_type = 'colab' AND l.target_id = ${id} ORDER BY l.id DESC LIMIT 50`)).map((l) => ({ acao: l.action as string, criadoEm: l.criado_em, quem: (l.quem ?? null) as string | null }));
  return { ...base, vendas, notificacoes, historico };
}
