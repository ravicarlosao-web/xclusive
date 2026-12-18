// REPROCESSAR as imagens JÁ guardadas no Bunny (fase 2 das imagens). Antes do PR «Otimizar imagens» (#234) as imagens ficavam guardadas TAL E QUAL (com EXIF/GPS, 7 MB…).
// Este script aplica-lhes as mesmas regras do envio (lib/processarImagem.ts): orientação EXIF aplicada, metadados TODOS removidos, máx. 1600 px (avatar 512), sem ampliar,
// WebP q80 (PNG com transparência mantém-na). GIF/animados, vídeos e KYC/provas NUNCA se tocam.
//
//   pnpm --filter @workspace/scripts exec tsx reprocessar-imagens-bunny.mjs [opções]
//
//   (nada)                    SIMULAÇÃO: conta o que faria, tamanhos antes/depois estimados e colunas a atualizar. Não escreve NADA (nem ficheiros de estado).
//   --aplicar                 faz mesmo (exige --confirmo-snapshot: «já tirei um snapshot da base na Neon»)
//   --limite N                no máximo N imagens nesta corrida;     --lote N   tamanho do lote (progresso e gravação do estado; por omissão 25)
//   --amostra N               simulação: quantas imagens se processam «a sério» (sem gravar) para estimar o tamanho final (por omissão 20)
//   --apagar-antigos          modo à parte: apaga os ficheiros ANTIGOS já substituídos (SIMULAÇÃO por omissão; só apaga com --aplicar --confirmo-snapshot)
//   --estado FICHEIRO         registo de estado (JSON por linha; retoma e é idempotente). Por omissão ./reprocessar-imagens-estado.jsonl
//   --csv FICHEIRO            auditoria antigo→novo. Por omissão ./reprocessar-imagens-mapa.csv
//
// Fluxo seguro POR IMAGEM: descarregar → processar → enviar a versão nova (.webp, chave nova) → VERIFICAR que responde 200 (URL assinado se for paid/) → só então atualizar a base
// (todas as colunas que apontam para a chave antiga, numa TRANSAÇÃO) → registar no CSV. Os ficheiros antigos não se apagam aqui. Se algo falhar, a imagem fica como estava.
// Variáveis: as MESMAS da API (DATABASE_URL, BUNNY_*). Nunca imprime ligações, chaves nem URLs assinados.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { otimizarImagem } from "../artifacts/api-server/src/lib/processarImagem.ts";
import { detetarTipoReal, BYTES_CABECALHO } from "../artifacts/api-server/src/lib/tipoFicheiro.ts";
import {
  createStorageKey, deleteFile, deletePrivate, getPrivateSignedUrl, getPublicSignedUrl, getPublicUrl, getStorageKeyFromPublicUrl,
  isPrivateStorageConfigured, isPublicSigningEnabled, isStorageConfigured, uploadFile, uploadPrivate,
} from "../artifacts/api-server/src/lib/storage.ts";

// ── Colunas que guardam chaves/URLs de IMAGEM (a lista completa; ver docs/deploy/pr-fase2-imagens/LEIA-ME.md) ──
const COLUNAS = [
  { tabela: "users", coluna: "avatar_url", id: "id", uso: "avatar" },
  { tabela: "users", coluna: "capa_url", id: "id", uso: "capa" },
  { tabela: "post_media", coluna: "url", id: "id", uso: "geral" },            // publicações e carrosséis (público e paid/)
  { tabela: "stories", coluna: "media_url", id: "id", uso: "geral" },
  { tabela: "highlights", coluna: "capa_url", id: "id", uso: "capa" },        // capas dos destaques
  { tabela: "messages", coluna: "media_url", id: "id", uso: "geral" },        // imagens de mensagens
  { tabela: "notifications", coluna: "post_thumbnail", id: "id", uso: "geral" },
  { tabela: "boas_vindas_config", coluna: "midia_url", id: "criadora_id", uso: "geral" },
  { tabela: "boas_vindas_envios", coluna: "midia_url", id: "id", uso: "geral" },
];
/** Só leitura: referências que BLOQUEIAM o apagar (provas guardadas). Nunca são alteradas. */
const SO_LEITURA = [
  { tabela: "reports", coluna: "alvo_snapshot", id: "id", jsonb: true },
  { tabela: "menor_cases", coluna: "acessos_preservados", id: "id", jsonb: true },
];
/** Colunas que o utilizador sabe que NÃO guardam imagens (não geram aviso na auditoria de colunas). */
const IGNORAR = new Set(["kyc_submissions.documento_key", "kyc_submissions.selfie_key", "kyc_submissions.liveness_key", "kursipay_pagamentos.checkout_url", "live_streams.stream_key", "platform_settings.key",
  "admin_login_controlo.chave", "admin_totp.chave_versao", "message_tips.chave_idempotencia", "purchases.chave_idempotencia", "subscriptions.chave_idempotencia", "boas_vindas_config.midia_tipo", "destaques.capa_post_id",
  "reports.alvo_snapshot_sha256", "menor_cases.acessos_preservados", "reports.alvo_snapshot", "topup_requests.comprovativo_nome"]);

/** O `sharp` vive no api-server (é onde está instalado): resolve-se a partir de lá, tal como o `processarImagem.ts` o faz. */
let _sharp;
async function carregarSharp() {
  _sharp ??= (await import(pathToFileURL(createRequire(new URL("../artifacts/api-server/package.json", import.meta.url)).resolve("sharp")).href)).default;
  return _sharp;
}
const EXT_VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i;
const EXT_REPROCESSAVEL = /\.(jpe?g|png|webp)$/i;
const LADO = { geral: 1600, avatar: 512, capa: 1600 };

const falhaUso = (m) => { console.error(`❌ ${m}`); process.exit(2); };
function lerArgs(argv) {
  const o = { aplicar: false, apagar: false, confirmo: false, limite: Infinity, lote: 25, amostra: 20, estado: "./reprocessar-imagens-estado.jsonl", csv: "./reprocessar-imagens-mapa.csv" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], valor = () => { const v = argv[++i]; if (v === undefined) falhaUso(`${a} precisa de um valor.`); return v; };
    const inteiro = () => { const n = Number(valor()); if (!Number.isInteger(n) || n < 1) falhaUso(`${a} precisa de um número inteiro maior que 0.`); return n; };
    if (a === "--aplicar") o.aplicar = true; else if (a === "--apagar-antigos") o.apagar = true; else if (a === "--confirmo-snapshot") o.confirmo = true;
    else if (a === "--limite") o.limite = inteiro(); else if (a === "--lote") o.lote = inteiro(); else if (a === "--amostra") o.amostra = inteiro();
    else if (a === "--estado") o.estado = valor(); else if (a === "--csv") o.csv = valor();
    else if (a === "--ajuda" || a === "-h") { console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n")); process.exit(0); }
    else falhaUso(`Argumento não reconhecido: ${a}. Usa --ajuda.`);
  }
  if (o.aplicar && !o.confirmo) falhaUso("--aplicar exige --confirmo-snapshot (tira primeiro um snapshot manual da base na Neon; ver docs/deploy/pr-fase2-imagens/LEIA-ME.md).");
  return o;
}
const opt = lerArgs(process.argv.slice(2));

// ── ambiente ──
if (!isStorageConfigured()) falhaUso("O armazenamento público do Bunny não está configurado (BUNNY_STORAGE_ZONE, BUNNY_STORAGE_PASSWORD, BUNNY_CDN_HOSTNAME).");
if (!isPrivateStorageConfigured()) console.warn("⚠️  A zona privada do Bunny não está configurada: as imagens paid/ serão saltadas.");
process.env.DOTENV_CONFIG_QUIET ??= "true";   // o pacote da base carrega .env e escreve avisos: sem ruído
let pool;
try { ({ pool } = await import("@workspace/db")); } catch (e) { console.error(`❌ Não foi possível ligar à base de dados (${e?.code ?? e?.name ?? "erro"}).`); process.exit(3); }
const q = (sql, p) => pool.query(sql, p);
const kb = (n) => Math.round(n / 1024);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
let parar = false;
process.on("SIGINT", () => { if (parar) process.exit(130); parar = true; console.log("\n⏸  A parar depois da imagem atual (Ctrl+C outra vez para sair já)…"); });

// ── classificação de um valor guardado ──
/** Valor guardado → { zona, chave } das imagens que este script pode tratar, ou { saltar: motivo }. */
function classificar(valor) {
  const v = String(valor ?? "").trim();
  if (!v) return { saltar: "vazio" };
  let chave = null;
  if (/^https?:\/\//i.test(v)) { chave = getStorageKeyFromPublicUrl(v); if (!chave) return { saltar: "externo" }; }
  else chave = v.replace(/^\/+/, "");
  if (chave.includes("..") || /[\\\u0000-\u001f]/.test(chave)) return { saltar: "chave_invalida" };
  if (chave.startsWith("kyc/") || chave.startsWith("provas/")) return { saltar: "kyc_ou_provas" };   // NUNCA
  const zona = chave.startsWith("paid/") ? "privada" : chave.startsWith("users/") ? "publica" : null;
  if (!zona) return { saltar: "pasta_desconhecida" };
  if (EXT_VIDEO.test(chave)) return { saltar: "video" };
  if (/\.gif$/i.test(chave)) return { saltar: "gif" };
  if (!EXT_REPROCESSAVEL.test(chave)) return { saltar: "extensao_desconhecida" };
  if (zona === "privada" && !isPrivateStorageConfigured()) return { saltar: "zona_privada_nao_configurada" };
  return { zona, chave };
}
const urlLeitura = (zona, chave) => (zona === "privada" ? getPrivateSignedUrl(chave, 300).url : isPublicSigningEnabled() ? getPublicSignedUrl(chave, 3600).url : getPublicUrl(chave));
const urlGuardada = (zona, chave) => (zona === "privada" ? chave : getPublicUrl(chave));   // forma canónica de escrita (a mesma da API)

async function comRepeticao(fn, vezes = 3) {
  let ultimo;
  for (let i = 0; i < vezes; i++) { try { return await fn(); } catch (e) { ultimo = e; if (e?.definitivo) throw e; await dormir(400 * (i + 1)); } }
  throw ultimo;
}
async function descarregar(zona, chave, maxBytes = 80 * 1024 * 1024) {
  return comRepeticao(async () => {
    const r = await fetch(urlLeitura(zona, chave), { signal: AbortSignal.timeout(60_000) });
    if (r.status === 404 || r.status === 403) { const e = new Error(`HTTP ${r.status}`); e.definitivo = true; e.codigo = "download_" + r.status; throw e; }
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { codigo: "download_" + r.status });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > maxBytes) throw Object.assign(new Error("demasiado grande"), { definitivo: true, codigo: "demasiado_grande" });
    return buf;
  });
}
async function tamanhoRemoto(zona, chave) {
  try { const r = await fetch(urlLeitura(zona, chave), { method: "HEAD", signal: AbortSignal.timeout(30_000) }); return r.ok ? Number(r.headers.get("content-length")) || null : null; } catch { return null; }
}

// ── recolha das imagens (um registo por CHAVE; várias colunas podem apontar para a mesma) ──
async function recolher() {
  const mapa = new Map();   // chave → { zona, uso, refs: [{tabela, coluna, id, valor}] }
  const saltados = new Map();
  const contarSalto = (m, t, c) => { const k = `${m}|${t}.${c}`; saltados.set(k, (saltados.get(k) ?? 0) + 1); };
  for (const { tabela, coluna, id, uso } of COLUNAS) {
    let ultimo = 0;
    for (;;) {
      const r = await q(`select ${id} as id, ${coluna} as valor from ${tabela} where ${coluna} is not null and ${coluna} <> '' and ${id} > $1 order by ${id} limit 5000`, [ultimo]);
      if (r.rows.length === 0) break;
      for (const { id: rid, valor } of r.rows) {
        ultimo = rid;
        const c = classificar(valor);
        if (c.saltar) { contarSalto(c.saltar, tabela, coluna); continue; }
        const e = mapa.get(c.chave) ?? { zona: c.zona, uso, refs: [] };
        if (uso === "avatar" && e.uso !== "avatar") e.uso = "avatar"; else if (uso === "capa" && e.uso === "geral") e.uso = "capa";
        e.refs.push({ tabela, coluna, id: rid, valor });
        mapa.set(c.chave, e);
      }
    }
  }
  return { mapa, saltados };
}
/** Colunas de texto/jsonb com nomes de «imagem» que NÃO estão na lista: aviso para ninguém ficar de fora. */
async function colunasDesconhecidas() {
  const conhecidas = new Set([...COLUNAS, ...SO_LEITURA].map((c) => `${c.tabela}.${c.coluna}`));
  const r = await q(`select table_name||'.'||column_name as c from information_schema.columns where table_schema='public' and data_type in ('text','character varying','jsonb','json')
    and column_name ~* '(url|key|chave|media|midia|thumb|capa|avatar|banner|foto|imagem|snapshot|preservad|cover|logo|image|path|ficheiro|file)'`);
  return r.rows.map((x) => x.c).filter((c) => !conhecidas.has(c) && !IGNORAR.has(c));
}

// ── estado e CSV ──
const estadoLinhas = () => (fs.existsSync(opt.estado) ? fs.readFileSync(opt.estado, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
function carregarEstado() {
  const porChave = new Map();
  for (const e of estadoLinhas()) porChave.set(e.chave, { ...(porChave.get(e.chave) ?? {}), ...e });
  return porChave;
}
const registarEstado = (e) => fs.appendFileSync(opt.estado, JSON.stringify({ ...e, em: new Date().toISOString() }) + "\n");
const CSV_CAB = "chave_antiga,chave_nova,zona,bytes_antes,bytes_depois,referencias,linhas_atualizadas,quando\n";
function registarCsv(l) {
  if (!fs.existsSync(opt.csv)) fs.writeFileSync(opt.csv, CSV_CAB);
  fs.appendFileSync(opt.csv, [l.antiga, l.nova, l.zona, l.antes, l.depois, l.refs, l.linhas, new Date().toISOString()].join(",") + "\n");
}
function lerCsv() {
  if (!fs.existsSync(opt.csv)) return [];
  return fs.readFileSync(opt.csv, "utf8").split("\n").slice(1).filter(Boolean).map((l) => { const [antiga, nova, zona] = l.split(","); return { antiga, nova, zona }; });
}

// ── processamento de UMA imagem ──
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "xclusive-reproc-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignora */ } });
async function processar(chave, e, { gravar }) {
  const entrada = path.join(TMP, `${randomUUID()}_in`), saida = path.join(TMP, `${randomUUID()}_out.webp`);
  try {
    const original = await descarregar(e.zona, chave);
    const real = detetarTipoReal(original.subarray(0, BYTES_CABECALHO));
    if (real?.familia !== "imagem") return { saltar: "nao_e_imagem" };
    fs.writeFileSync(entrada, original);
    if (/\.webp$/i.test(chave)) {   // já .webp: só se reprocessa se ainda tiver metadados ou for maior que o permitido
      const sharp = await carregarSharp();
      const m = await sharp(entrada, { limitInputPixels: 100_000_000 }).metadata().catch(() => null);
      if (m && !m.exif && !m.xmp && !m.iptc && !m.icc && !(m.pages > 1) && Math.max(m.width ?? 0, m.height ?? 0) <= LADO[e.uso]) return { saltar: "ja_limpo" };
      if (m && m.pages > 1) return { saltar: "animado" };
    }
    const r = await otimizarImagem(entrada, saida, e.uso);
    if (r.mantida) return { saltar: "animado" };
    const novo = fs.readFileSync(saida);
    return { original, novo };
  } finally { fs.rmSync(entrada, { force: true }); fs.rmSync(saida, { force: true }); }
}
async function enviarEVerificar(zona, chaveNova, novo) {
  await comRepeticao(() => (zona === "privada" ? uploadPrivate(novo, chaveNova, "image/webp") : uploadFile(novo, chaveNova, "image/webp")));
  // VERIFICAR antes de tocar na base: responde 200, é WebP e tem os mesmos bytes
  const r = await comRepeticao(async () => {
    const resp = await fetch(urlLeitura(zona, chaveNova), { signal: AbortSignal.timeout(60_000) });
    if (resp.status !== 200) throw Object.assign(new Error(`HTTP ${resp.status}`), { codigo: "verificacao_" + resp.status });
    return { buf: Buffer.from(await resp.arrayBuffer()), tipo: resp.headers.get("content-type") ?? "" };
  });
  if (!/image\/webp/i.test(r.tipo) || r.buf.length !== novo.length || Buffer.compare(r.buf, novo) !== 0) throw Object.assign(new Error("verificação"), { codigo: "verificacao_conteudo" });
}
const apagarNovo = async (zona, chaveNova) => { try { if (zona === "privada") await deletePrivate(chaveNova); else await deleteFile(chaveNova); } catch { /* melhor esforço: o ficheiro novo ficaria órfão, nunca apontado */ } };

/** Atualiza TODAS as colunas que apontam para a chave antiga, numa transação. Devolve as linhas atualizadas. */
async function atualizarBase(chaveAntiga, zona, chaveNova, refs) {
  const cli = await pool.connect();
  try {
    await cli.query("begin");
    let linhas = 0;
    const porColuna = new Map();
    for (const r of refs) { const k = `${r.tabela}.${r.coluna}`; const v = porColuna.get(k) ?? { ...r, valores: new Set() }; v.valores.add(r.valor); porColuna.set(k, v); }
    for (const { tabela, coluna, valores } of porColuna.values()) {
      for (const antigo of valores) {
        const novo = String(antigo).includes(chaveAntiga) ? String(antigo).replace(chaveAntiga, chaveNova) : urlGuardada(zona, chaveNova);
        const r = await cli.query(`update ${tabela} set ${coluna} = $1 where ${coluna} = $2`, [novo, antigo]);
        linhas += r.rowCount ?? 0;
      }
    }
    await cli.query("commit");
    return linhas;
  } catch (e) { try { await cli.query("rollback"); } catch { /* ignora */ } throw e; }
  finally { cli.release(); }
}

// ── modo normal (simulação ou aplicar) ──
async function modoReprocessar() {
  console.log(opt.aplicar ? "▶ MODO APLICAR (escreve no Bunny e na base)" : "▶ SIMULAÇÃO (não escreve nada; usa --aplicar --confirmo-snapshot para aplicar)");
  const desconhecidas = await colunasDesconhecidas();
  if (desconhecidas.length) console.warn(`⚠️  Colunas com nome de «imagem» que o script NÃO trata (confirma que não guardam imagens): ${desconhecidas.join(", ")}`);
  const { mapa, saltados } = await recolher();
  const estado = carregarEstado();
  const pendentes = [...mapa.keys()].sort().filter((k) => !["feito"].includes(estado.get(k)?.estado) && !["saltado"].includes(estado.get(k)?.estado));
  console.log(`Imagens distintas encontradas: ${mapa.size} (${pendentes.length} por tratar; ${mapa.size - pendentes.length} já tratadas/saltadas no estado)`);

  const porZona = {}, porExt = {}, porColuna = {};
  for (const [k, e] of mapa) { porZona[e.zona] = (porZona[e.zona] ?? 0) + 1; const x = (/\.([a-z0-9]+)$/i.exec(k)?.[1] ?? "?").toLowerCase(); porExt[x] = (porExt[x] ?? 0) + 1; for (const r of e.refs) { const c = `${r.tabela}.${r.coluna}`; porColuna[c] = (porColuna[c] ?? 0) + 1; } }
  console.log("Por zona:", JSON.stringify(porZona), "· por extensão:", JSON.stringify(porExt));
  console.log("Colunas a atualizar (referências):"); for (const [c, n] of Object.entries(porColuna).sort()) console.log(`  ${c}: ${n}`);
  if (saltados.size) { console.log("Saltadas à partida:"); for (const [c, n] of [...saltados].sort()) console.log(`  ${c}: ${n}`); }

  if (!opt.aplicar) return simular(mapa, pendentes);

  fs.mkdirSync(path.dirname(path.resolve(opt.estado)), { recursive: true }); fs.mkdirSync(path.dirname(path.resolve(opt.csv)), { recursive: true });
  const r = { feitas: 0, saltadas: new Map(), falhadas: 0, bytesAntes: 0, bytesDepois: 0, linhas: 0 };
  const alvo = pendentes.slice(0, opt.limite === Infinity ? pendentes.length : opt.limite);
  console.log(`A tratar ${alvo.length} imagem(ns) em lotes de ${opt.lote}…`);
  let n = 0;
  for (const chave of alvo) {
    if (parar) break;
    n++;
    const e = mapa.get(chave), ant = estado.get(chave);
    try {
      let chaveNova = ant?.estado === "enviado" ? ant.nova : null, antes = ant?.antes ?? 0, depois = ant?.depois ?? 0;
      if (!chaveNova) {
        const p = await processar(chave, e, { gravar: true });
        if (p.saltar) { registarEstado({ chave, estado: "saltado", motivo: p.saltar }); r.saltadas.set(p.saltar, (r.saltadas.get(p.saltar) ?? 0) + 1); continue; }
        chaveNova = createStorageKey(chave.slice(0, chave.lastIndexOf("/")), "webp");
        antes = p.original.length; depois = p.novo.length;
        try { await enviarEVerificar(e.zona, chaveNova, p.novo); } catch (err) { await apagarNovo(e.zona, chaveNova); throw err; }
        registarEstado({ chave, estado: "enviado", nova: chaveNova, antes, depois });
        if (process.env.REPROCESSAR_TESTE_PARAR_APOS_ENVIAR === "1") process.exit(9);   // SÓ para testes (simula uma interrupção entre o envio e a base)
      } else {
        // retoma: o ficheiro novo já foi enviado; confirma que continua a responder 200 antes de tocar na base
        const resp = await fetch(urlLeitura(e.zona, chaveNova), { signal: AbortSignal.timeout(60_000) });
        if (resp.status !== 200) throw Object.assign(new Error("novo ausente"), { codigo: "verificacao_" + resp.status });
      }
      let linhas;
      try { linhas = await atualizarBase(chave, e.zona, chaveNova, e.refs); } catch (err) { await apagarNovo(e.zona, chaveNova); registarEstado({ chave, estado: "falhou", motivo: "base_de_dados" }); throw Object.assign(err, { codigo: "base_de_dados" }); }
      registarEstado({ chave, estado: "feito", nova: chaveNova, antes, depois, linhas });
      registarCsv({ antiga: chave, nova: chaveNova, zona: e.zona, antes, depois, refs: e.refs.length, linhas });
      r.feitas++; r.bytesAntes += antes; r.bytesDepois += depois; r.linhas += linhas;
    } catch (err) {
      r.falhadas++;
      const motivo = err?.codigo ?? err?.name ?? "erro";
      if (motivo !== "base_de_dados") registarEstado({ chave, estado: "falhou", motivo });
      console.warn(`  ✗ ${chave.split("/").slice(0, 2).join("/")}/…${chave.slice(-12)}: ${motivo}`);
      if (process.env.REPROCESSAR_DEPURAR === "1") console.warn(String(err?.stack ?? err).split("\n").slice(0, 6).join("\n"), err?.cause ? `\n  causa: ${err.cause.code ?? err.cause.name}: ${String(err.cause.message).slice(0, 200)}` : "");
    }
    if (n % opt.lote === 0 || n === alvo.length) console.log(`  [${n}/${alvo.length}] feitas ${r.feitas} · saltadas ${[...r.saltadas.values()].reduce((a, b) => a + b, 0)} · falhadas ${r.falhadas} · poupados ${kb(r.bytesAntes - r.bytesDepois)} KB`);
  }
  console.log("\n══ RESUMO ══");
  console.log(`Processadas: ${r.feitas} · Saltadas: ${[...r.saltadas.values()].reduce((a, b) => a + b, 0)} ${JSON.stringify(Object.fromEntries(r.saltadas))} · Falhadas: ${r.falhadas}`);
  console.log(`Antes: ${kb(r.bytesAntes)} KB · Depois: ${kb(r.bytesDepois)} KB · Poupados: ${kb(r.bytesAntes - r.bytesDepois)} KB · Linhas atualizadas na base: ${r.linhas}`);
  console.log(`Auditoria: ${opt.csv} · Estado: ${opt.estado} (os ficheiros antigos NÃO foram apagados: usa --apagar-antigos mais tarde)`);
  return r.falhadas > 0 ? 1 : 0;
}

/** Simulação: tamanhos reais (HEAD) e uma AMOSTRA processada «a sério» (sem gravar) para estimar o tamanho final. */
async function simular(mapa, pendentes) {
  const alvo = pendentes.slice(0, opt.limite === Infinity ? pendentes.length : opt.limite);
  let antes = 0, medidas = 0;
  for (let i = 0; i < alvo.length; i += 8) {
    const lote = await Promise.all(alvo.slice(i, i + 8).map((k) => tamanhoRemoto(mapa.get(k).zona, k)));
    for (const t of lote) if (t) { antes += t; medidas++; }
  }
  const amostra = [], porRatio = [];
  for (const k of alvo.slice(0, Math.max(opt.amostra, 0))) {
    try { const p = await processar(k, mapa.get(k), { gravar: false }); if (p.saltar) { amostra.push(p.saltar); continue; } porRatio.push(p.novo.length / p.original.length); }
    catch { amostra.push("falhou"); }
  }
  const ratio = porRatio.length ? porRatio.reduce((a, b) => a + b, 0) / porRatio.length : null;
  console.log(`\n══ SIMULAÇÃO ══ (nada foi escrito)`);
  console.log(`Imagens a tratar: ${alvo.length} · tamanho atual medido em ${medidas}: ${kb(antes)} KB`);
  if (ratio !== null) console.log(`Amostra de ${porRatio.length} imagens processadas (sem gravar): ficam em média com ${(ratio * 100).toFixed(0)} % do tamanho → depois ≈ ${kb(antes * ratio)} KB (poupança estimada ≈ ${kb(antes * (1 - ratio))} KB)`);
  else console.log("Sem amostra suficiente para estimar o tamanho final.");
  if (amostra.length) console.log(`Na amostra, ficaram de fora: ${JSON.stringify(amostra.reduce((a, m) => ({ ...a, [m]: (a[m] ?? 0) + 1 }), {}))}`);
  console.log("Colunas que seriam atualizadas: as listadas acima. Sem --aplicar nada muda.");
  return 0;
}

// ── --apagar-antigos ──
/** Quantas referências há na base a esta chave (todas as colunas, incluindo as que guardam provas). */
async function referencias(chave) {
  let n = 0;
  for (const c of [...COLUNAS, ...SO_LEITURA]) {
    const alvo = c.jsonb ? `${c.coluna}::text like '%' || $1 || '%'` : `(${c.coluna} = $1 or ${c.coluna} like '%/' || $1 or ${c.coluna} like '%' || $1 || '?%')`;
    n += Number((await q(`select count(*)::int as n from ${c.tabela} where ${alvo}`, [chave])).rows[0].n);
  }
  return n;
}
async function modoApagar() {
  console.log(opt.aplicar ? "▶ APAGAR ANTIGOS — a apagar a sério" : "▶ APAGAR ANTIGOS — SIMULAÇÃO (nada é apagado; usa --aplicar --confirmo-snapshot)");
  const estado = carregarEstado(), mapa = lerCsv();
  const r = { apagados: 0, bloqueados: new Map(), falhados: 0, bytes: 0 };
  const bloq = (m) => r.bloqueados.set(m, (r.bloqueados.get(m) ?? 0) + 1);
  let n = 0;
  for (const { antiga, nova, zona } of mapa) {
    if (parar || n >= opt.limite) break;
    if (estado.get(antiga)?.apagado) continue;
    n++;
    const classe = classificar(antiga);
    if (!classe.chave || classe.chave !== antiga) { bloq("chave_antiga_nao_elegivel"); continue; }   // nunca kyc/provas nem outras pastas
    if (estado.get(antiga)?.estado !== "feito" || estado.get(antiga)?.nova !== nova) { bloq("sem_registo_de_estado_feito"); continue; }
    if (antiga === nova) { bloq("antiga_igual_a_nova"); continue; }
    // 1. a versão nova tem de continuar a responder 200
    const verif = await fetch(urlLeitura(zona, nova), { signal: AbortSignal.timeout(60_000) }).then((x) => x.status).catch(() => 0);
    if (verif !== 200) { bloq("nova_nao_responde_200"); continue; }
    // 2. a base já tem de apontar para a nova e NENHUMA coluna pode ainda apontar para a antiga (inclui provas guardadas)
    if ((await referencias(nova)) < 1) { bloq("base_nao_aponta_para_a_nova"); continue; }
    const ainda = await referencias(antiga);
    if (ainda > 0) { bloq("ainda_referenciada"); continue; }
    if (!opt.aplicar) { r.apagados++; continue; }
    try {
      if (zona === "privada") await deletePrivate(antiga); else await deleteFile(antiga);
      registarEstado({ chave: antiga, apagado: true });
      r.apagados++;
    } catch (err) { r.falhados++; console.warn(`  ✗ não foi possível apagar …${antiga.slice(-14)} (${err?.name ?? "erro"})`); }
    if (n % opt.lote === 0) console.log(`  [${n}/${mapa.length}] ${opt.aplicar ? "apagados" : "a apagar"} ${r.apagados} · bloqueados ${[...r.bloqueados.values()].reduce((a, b) => a + b, 0)}`);
  }
  console.log("\n══ RESUMO ══");
  console.log(`${opt.aplicar ? "Apagados" : "Seriam apagados"}: ${r.apagados} · Bloqueados: ${[...r.bloqueados.values()].reduce((a, b) => a + b, 0)} ${JSON.stringify(Object.fromEntries(r.bloqueados))} · Falhados: ${r.falhados}`);
  return r.falhados > 0 ? 1 : 0;
}

let codigo = 1;
try { codigo = opt.apagar ? await modoApagar() : await modoReprocessar(); }
catch (e) { console.error(`❌ Erro: ${e?.codigo ?? e?.name ?? "erro"}`); codigo = 1; }
finally { try { await pool.end(); } catch { /* ignora */ } }
process.exit(codigo);
