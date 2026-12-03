/**
 * Deteção de navegadores EMBUTIDOS em aplicações (Instagram, TikTok, Facebook…), só pelo user-agent.
 * Dentro deles o login com Google é recusado pela Google (erro 403 `disallowed_useragent`), o «Partilhar → Adicionar ao ecrã principal» não existe
 * e a câmara pode falhar. A pessoa tem de abrir o endereço no navegador (Chrome ou Safari).
 *
 * Regras: nunca para robots (Googlebot, Bingbot, pré-visualizadores de ligações…), nunca para navegadores normais (Chrome, Safari, Firefox, Edge, Samsung,
 * Opera, DuckDuckGo) e nunca para a app instalada (PWA em modo «standalone», cujo user-agent no iPhone também não tem «Safari»).
 */
export type SistemaApp = 'android' | 'ios' | 'outro';
export interface AppEmbutida { app: string; sistema: SistemaApp }

/** Robots e pré-visualizadores de ligações: NUNCA se tratam como app embutida (o conteúdo é igual para todos; ver `emAppEmbutida`). */
const ROBOTS = /bot\b|bot\/|crawl|spider|slurp|facebookexternalhit|Facebot|Googlebot|Google-InspectionTool|AdsBot|Mediapartners|bingbot|BingPreview|Applebot|DuckDuckBot|YandexBot|Baiduspider|Embedly|Slackbot|Discordbot|TelegramBot|WhatsApp\/|Twitterbot|LinkedInBot|Pinterestbot|SkypeUriPreview|Lighthouse|HeadlessChrome|PetalBot|SemrushBot|AhrefsBot/i;

/** Marcas de aplicações conhecidas (a 1.ª que casar dá o nome). Ordem: as mais específicas primeiro. */
const APPS: [string, RegExp][] = [
  ['Instagram', /Instagram/i],
  ['Messenger', /Orca-Android|MessengerLite|FBAN\/Messenger|FB_IAB\/MESSENGER|\[FB_IAB\/Orca/i],
  ['Facebook', /FBAN|FBAV|FB_IAB|FBIOS|FB4A|FBSV|\bFBDV\b/],
  ['TikTok', /TikTok|musical_ly|Bytedance|ByteLocale|BytedanceWebview|\btrill_|\bAweme\b|\baweme_/i],
  ['Snapchat', /Snapchat/i],
  ['LinkedIn', /LinkedInApp/i],
  ['Line', /\bLine\/\d/],
  ['X (Twitter)', /Twitter for (iPhone|Android|iPad)|TwitterAndroid|TwitterForiPhone/i],
  ['Pinterest', /Pinterest\/|Pinterest for (iPhone|Android)/i],
  ['WeChat', /MicroMessenger/i],
  ['KakaoTalk', /KAKAOTALK/i],
];

/** Navegadores normais de iPhone (têm o seu próprio nome no user-agent). */
const NAVEGADORES_IOS = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\/|Brave|Focus|Coast\/|YaBrowser|SamsungBrowser|Mint Browser/i;

export const sistemaDe = (ua: string): SistemaApp => (/Android/i.test(ua) ? 'android' : /iPhone|iPad|iPod/i.test(ua) ? 'ios' : 'outro');

/**
 * Devolve a app (e o sistema) se o user-agent for de um navegador embutido, ou `null`.
 * `standalone`: a página está instalada como app (modo «standalone»); nunca conta como embutida.
 */
export function emAppEmbutida(ua: string, opcoes: { standalone?: boolean } = {}): AppEmbutida | null {
  if (!ua || ROBOTS.test(ua) || opcoes.standalone) return null;
  const sistema = sistemaDe(ua);
  for (const [app, re] of APPS) if (re.test(ua)) return { app, sistema };
  // WebView do Android: o Chrome em WebView acrescenta «; wv)» ao user-agent (o Chrome normal nunca).
  if (sistema === 'android' && /;\s*wv\)/.test(ua)) return { app: 'Navegador da app', sistema };
  // WebView do iPhone/iPad: WebKit sem «Safari/» e sem o nome de outro navegador (o Safari e os outros navegadores têm sempre um dos dois).
  if (sistema === 'ios' && /AppleWebKit/.test(ua) && !/Safari\//.test(ua) && !NAVEGADORES_IOS.test(ua)) return { app: 'Navegador da app', sistema };
  return null;
}

/** Para a página atual: lê o user-agent e o modo «standalone» do navegador. Resultado calculado uma vez. */
let guardado: AppEmbutida | null | undefined;
export function appEmbutidaAtual(): AppEmbutida | null {
  if (guardado !== undefined) return guardado;
  try {
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches === true || (navigator as unknown as { standalone?: boolean }).standalone === true;
    guardado = emAppEmbutida(navigator.userAgent, { standalone });
  } catch { guardado = null; }
  return guardado;
}

/** Endereço da página SEM parâmetros nem âncora (nunca copia tokens): o que a pessoa vai colar no navegador. */
export function enderecoParaCopiar(): string {
  try { return window.location.origin + window.location.pathname; } catch { return ''; }
}

/** Ligação `intent://` (Android): abre o endereço no Chrome; se o Chrome não existir, volta ao endereço normal. Nem todas as apps a deixam abrir. */
export function ligacaoIntentChrome(endereco: string): string | null {
  try {
    const u = new URL(endereco);
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${u.protocol.replace(':', '')};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(endereco)};end`;
  } catch { return null; }
}
