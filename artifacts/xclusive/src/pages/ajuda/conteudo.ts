import { EMAIL_CONTACTO } from '@/lib/contactos';
import { LIMITE_CAPA_MB, LIMITE_IMAGEM_MB, LIMITE_UPLOAD_MB, MAX_FICHEIROS_UPLOAD } from '@/lib/limitesUpload';
import { MAX_BYTES_IMAGEM } from '@/components/mensagens/imagemMensagem';
import type { TemaAjuda } from '@/lib/ajuda';

/**
 * Perguntas e respostas da Central de Ajuda. SÓ o que o produto faz hoje, em português simples, por «tu».
 * Ligações: `[texto](/rota)` (as páginas legais ligam-se, nunca se copiam). Os limites vêm das constantes do produto.
 */
export interface Pergunta { id: string; tema: TemaAjuda; pergunta: string; resposta: string[] }

const MB_MENSAGEM = Math.round(MAX_BYTES_IMAGEM / (1024 * 1024));
const NEUTRA = `Escreve-nos para ${EMAIL_CONTACTO} e ajudamos-te.`;

export const PERGUNTAS: Pergunta[] = [
  // ── Conta e acesso ─────────────────────────────────────────────────────────────────────────────────────────────────
  { id: 'criar-conta', tema: 'conta', pergunta: 'Como crio uma conta?', resposta: [
    'Na página inicial toca em [Criar conta](/registo) e preenche os dados. Para criares a conta tens de aceitar os Termos e as políticas, aceitar os cookies e o armazenamento local, e declarar que tens 18 anos ou mais.',
    'Os documentos estão em [Termos e Condições](/termos), [Política de Privacidade](/privacidade) e [Política de Cookies](/cookies).'] },
  { id: 'verificar-email', tema: 'conta', pergunta: 'Como verifico o meu email?', resposta: [
    'Enviamos-te um email com uma ligação: abre-a para confirmar. A ligação só pode ser usada uma vez e só vale durante um tempo limitado: o próprio email diz durante quanto tempo.',
    'Se a ligação já foi usada, expirou ou não está correta, entra na tua conta e pede um novo email de verificação. Quando pedes um novo, o anterior deixa de funcionar.',
    'Precisas do email verificado para pedires para ser criador ou criadora.'] },
  { id: 'recuperar-password', tema: 'conta', pergunta: 'Esqueci-me da palavra-passe. E agora?', resposta: [
    'Em [Esqueceste a palavra-passe?](/esqueceste-password) escreve o teu email e enviamos-te uma ligação para escolheres uma nova (entre 8 e 128 caracteres). Se o email não chegar, confirma que o escreveste bem e espreita a pasta de spam.',
    'A ligação só pode ser usada uma vez e só vale durante um tempo limitado: o próprio email diz durante quanto tempo. Se já foi usada ou expirou, pede uma nova (a anterior deixa de funcionar).',
    'Quando mudas a palavra-passe, as sessões abertas são terminadas por segurança.'] },
  { id: 'sessao-expirada', tema: 'conta', pergunta: 'Porque me aparece «A tua sessão expirou»?', resposta: [
    'Enquanto usas a app, a tua sessão renova-se sozinha. Quando já não é possível renová-la (por exemplo, passou muito tempo sem a usares) pedimos-te que entres outra vez e mostramos «A tua sessão expirou. Entra novamente para continuares.».',
    'As sessões também terminam quando mudas a palavra-passe. Se estavas a publicar, guardamos neste aparelho o texto e as escolhas da publicação (legenda, localização, audiência, +18, exclusivo e preço); ao voltares, tens de voltar a escolher as fotos e os vídeos.'] },
  { id: 'conta-suspensa', tema: 'conta', pergunta: 'A minha conta foi suspensa. O que faço?', resposta: [
    `Se achas que é um engano, como diz o aviso que vês ao entrar, escreve para ${EMAIL_CONTACTO} a partir do email da tua conta e explica o que aconteceu.`,
    'Normalmente respondemos em até 1 dia útil. Não podemos garantir o resultado da revisão.'] },
  { id: 'encerrar-conta', tema: 'conta', pergunta: 'Como encerro a minha conta?', resposta: [
    'Em Definições, na «Zona de perigo», podes encerrar a conta. Encerrar torna-a inacessível e invisível, e podes pedir a reabertura nos primeiros 30 dias.', NEUTRA] },

  // ── Verificação de identidade (KYC) ────────────────────────────────────────────────────────────────────────────────
  { id: 'kyc-o-que-e', tema: 'kyc', pergunta: 'O que é a verificação de identidade?', resposta: [
    'É o passo para te tornares criador ou criadora: confirmamos quem és para desbloqueares as ferramentas de monetização. Só as contas de criador verificadas podem publicar.',
    'Antes de começares, lê os [Termos para Criadoras](/termos-criadoras) e o [Modelo de Consentimento de Terceiros](/modelo-consentimento).'] },
  { id: 'kyc-o-que-pedem', tema: 'kyc', pergunta: 'O que me pedem?', resposta: [
    'Um documento válido (Bilhete de Identidade, Passaporte ou Carta de Condução), ter 18 anos ou mais, o email verificado e um aparelho com câmara. Convém haver boa iluminação.',
    'O processo tem cinco passos: dados pessoais, documento, selfie, verificação de presença e revisão do que enviaste.'] },
  { id: 'kyc-quanto-demora', tema: 'kyc', pergunta: 'Quanto tempo demora e como vejo o resultado?', resposta: [
    'Preencher o pedido leva cerca de 5 minutos. Depois a nossa equipa analisa: normalmente analisamos cada pedido em até 1 dia útil, mas não é um prazo garantido.',
    'Enquanto está em análise vês a faixa «Verificação em análise» no Início, no teu perfil e no Painel do Criador, e no ecrã da verificação aparece «em análise» com a data de envio. Não precisas de enviar mais nada.',
    'Quando há decisão recebes uma notificação na app, em Notificações: se foi aprovada, já podes usar a tua conta de criadora; se não foi aprovada, a notificação diz o motivo (quando existe) e que podes submeter de novo em «Tornar-se Criador».'] },
  { id: 'kyc-recusada', tema: 'kyc', pergunta: 'A minha verificação foi recusada. E agora?', resposta: [
    'No ecrã da verificação vês que o pedido não foi aprovado e, quando existe, o motivo, e podes submeter de novo. Se não percebeste o motivo, ' + NEUTRA.charAt(0).toLowerCase() + NEUTRA.slice(1)] },
  // ENCAIXE-PR-AJUDA-KYC-PRIVACIDADE: a resposta «Como são guardados os meus documentos?» entra aqui, depois do PR de privacidade do KYC (NÃO escrever antes: não se inventa o que o produto ainda não definiu).

  // ── Pagamentos e carteira ──────────────────────────────────────────────────────────────────────────────────────────
  { id: 'carregar', tema: 'pagamentos', pergunta: 'Como carrego a minha carteira?', resposta: [
    'Em [Carteira](/carteira) toca em carregar. Primeiro escolhes o valor (há valores sugeridos ou escreves outro; se for baixo demais, o ecrã diz qual é o valor mínimo) e depois o método.',
    'Os métodos e o valor mínimo aparecem sempre no ecrã de carregar. Os métodos que não estão disponíveis nesse momento aparecem desativados, com o aviso respetivo.',
    'Vai a Carteira → Carregar, escolhe o valor e o método. Com Multicaixa Express aprovas o pagamento na app Multicaixa Express. Com Pagamento por Referência recebes uma entidade e uma referência e pagas no ATM ou na app Multicaixa Express. O saldo é creditado automaticamente quando o pagamento é confirmado.'] },
  { id: 'saldo', tema: 'pagamentos', pergunta: 'Onde vejo o meu saldo e os movimentos?', resposta: [
    'Na [Carteira](/carteira) vês o saldo e o histórico de movimentos.'] },
  { id: 'pendente', tema: 'pagamentos', pergunta: 'O meu carregamento está «pendente». O que significa?', resposta: [
    'Num pagamento online, estamos a aguardar a confirmação: o saldo é creditado automaticamente assim que for confirmado. Numa transferência, a nossa equipa verifica o comprovativo e o saldo é creditado quando a transferência for confirmada.',
    `A confirmação de transferências e de pagamentos pendentes demora normalmente até 1 dia útil (não é um prazo garantido). Se passar disso, escreve para ${EMAIL_CONTACTO} com o teu nome de utilizador, o valor, a data e, se tiveres, o comprovativo.`,
    'Os métodos de pagamento disponíveis aparecem no ecrã de carregar.'] },
  { id: 'regras-pagamentos', tema: 'pagamentos', pergunta: 'Onde leio as regras de pagamentos?', resposta: [
    'Na [Política de Reembolsos e Pagamentos](/reembolsos). Para o resto, vê os [Termos e Condições](/termos).'] },
  // ENCAIXE-PR-AJUDA-GORJETA: perguntas sobre gorjetas (enviar, valor, o que a criadora recebe) entram aqui quando o produto as definir por completo.

  // ── Subscrições e conteúdo exclusivo ───────────────────────────────────────────────────────────────────────────────
  { id: 'o-que-e-exclusivo', tema: 'subscricoes', pergunta: 'O que é o conteúdo exclusivo?', resposta: [
    'São publicações marcadas como exclusivas pela criadora: ficam disponíveis a quem tem uma subscrição ativa. Algumas têm um preço de desbloqueio, que se paga com o saldo da carteira.'] },
  { id: 'como-subscrever', tema: 'subscricoes', pergunta: 'Como subscrevo uma criadora?', resposta: [
    'Abre o perfil da criadora: na secção «Assinatura» está o botão «Subscrever». À direita do botão vês o preço do plano («… / mês») ou «GRATUITO», se o plano for gratuito. Nos perfis de quem não é criadora, e no teu próprio perfil, a secção não aparece.',
    'Ao tocares em «Subscrever» abre-se uma janela com o nome do plano, os benefícios, o valor mensal e o teu saldo. Para confirmares precisas de saldo suficiente: se não tiveres, a janela avisa («Saldo insuficiente. Carrega a tua carteira primeiro.») e podes ir à [Carteira](/carteira).',
    'Depois de confirmares, a subscrição fica ativa e vês até quando é válida. Dura 1 mês e a renovação é sempre manual. Se a criadora ainda não tem uma subscrição disponível, o perfil diz-te isso.'] },
  { id: 'renovacao', tema: 'subscricoes', pergunta: 'A subscrição renova sozinha?', resposta: [
    'Não. Quando uma subscrição termina avisamos-te e a renovação é manual: só renova se quiseres, no perfil da criadora («Renovar»). Na mesma secção podes cancelar a subscrição, e continuas a ter acesso até ao fim do período.'] },
  { id: 'desbloquear', tema: 'subscricoes', pergunta: 'Como desbloqueio uma publicação com preço?', resposta: [
    'Abre a publicação e escolhe desbloquear. O valor é descontado do saldo da tua carteira, por isso confirma que tens saldo suficiente. Para teres saldo, vê «Como carrego a minha carteira?».'] },

  // ── Publicar ───────────────────────────────────────────────────────────────────────────────────────────────────────
  { id: 'quem-pode-publicar', tema: 'publicar', pergunta: 'Quem pode publicar?', resposta: [
    'Só as contas de criador que já foram verificadas. Se ainda não és, vê o tema «Verificação de identidade». Se o teu pedido ainda está em análise, a publicação fica indisponível até seres aprovada.'] },
  { id: 'formatos-limites', tema: 'publicar', pergunta: 'Que formatos e tamanhos posso enviar?', resposta: [
    `Fotos em JPG, PNG, WEBP ou GIF, até ${LIMITE_IMAGEM_MB} MB cada. Vídeos em MP4, MOV ou WEBM, até ${LIMITE_UPLOAD_MB} MB cada. Até ${MAX_FICHEIROS_UPLOAD} ficheiros por publicação.`,
    'Fotos do iPhone em HEIC: tentamos convertê-las para JPG no teu navegador. Se não for possível, aparece um aviso: escolhe outra foto ou tira uma nova.',
    'A publicação aparece no feed com a proporção original, sem cortes.'] },
  { id: 'mais-18', tema: 'publicar', pergunta: 'Porque me perguntam se o conteúdo é +18?', resposta: [
    'A marcação é obrigatória nas publicações com ficheiros: o conteúdo +18 só aparece a quem confirmou ter 18 anos ou mais. Lê a [Política de Conteúdo](/politica-de-conteudo).'] },
  { id: 'envio-falhou', tema: 'publicar', pergunta: 'O envio falhou ou ficou parado. O que faço?', resposta: [
    'Os teus dados e ficheiros ficam no ecrã. Toca em «Tentar de novo» quando a ligação voltar; se preferires, usa «Cancelar envio» e volta ao último passo. Se o envio falhar porque o tipo de ficheiro não é aceite, o ficheiro é retirado da lista e podes continuar com os outros.'] },
  { id: 'avatar-capa', tema: 'publicar', pergunta: 'Que imagem posso usar na foto de perfil e no banner?', resposta: [
    `Foto de perfil: JPG, PNG, WEBP ou GIF. Banner: JPG, PNG ou WEBP, até ${LIMITE_CAPA_MB} MB, com tamanho recomendado 1500 x 450 px.`] },

  // ── Mensagens ──────────────────────────────────────────────────────────────────────────────────────────────────────
  { id: 'enviar-mensagem', tema: 'conversas', pergunta: 'Como envio uma mensagem?', resposta: [
    'Em [Mensagens](/mensagens) toca em «Nova mensagem» e escolhe entre as pessoas que segues. Também podes enviar imagens (JPG, PNG ou WebP, até ' + MB_MENSAGEM + ' MB).'] },
  { id: 'nao-enviada', tema: 'conversas', pergunta: 'Uma mensagem aparece como «Não enviada». E agora?', resposta: [
    'Toca nela para reenviar ou apaga-a. Se foi por falta de ligação, as mensagens por enviar seguem sozinhas quando a ligação voltar. O texto não se perde.'] },
  { id: 'nao-posso-escrever', tema: 'conversas', pergunta: 'Porque não consigo escrever a uma pessoa?', resposta: [
    'Pode ser porque bloqueaste essa conta (podes desbloquear), ou porque a pessoa só recebe mensagens de quem a segue ou subscreve. O ecrã da conversa diz qual é o caso.'] },
  { id: 'bloquear', tema: 'conversas', pergunta: 'Como bloqueio alguém?', resposta: [
    'Na conversa, abre o menu (os três pontos) e escolhe «Bloquear». O bloqueio aplica-se às mensagens. Para desbloquear, usa o mesmo menu.'] },

  // ── Privacidade e segurança ────────────────────────────────────────────────────────────────────────────────────────
  { id: 'dados', tema: 'privacidade', pergunta: 'Onde leio como tratam os meus dados?', resposta: [
    'Na [Política de Privacidade](/privacidade) e na [Política de Cookies](/cookies). Para dúvidas, ' + NEUTRA.charAt(0).toLowerCase() + NEUTRA.slice(1)] },
  { id: 'seguranca-conta', tema: 'privacidade', pergunta: 'Como mantenho a conta segura?', resposta: [
    'Usa uma palavra-passe que não uses noutros sítios (entre 8 e 128 caracteres) e não a partilhes com ninguém, nem por email. Termina a sessão em aparelhos que não são teus, em Definições, com «Terminar Sessão».'] },
  { id: 'direitos-autor', tema: 'privacidade', pergunta: 'Alguém publicou conteúdo meu sem autorização. O que faço?', resposta: [
    'Vê [Direitos de Autor e Pedidos de Retirada](/direitos-de-autor) para saber como pedir a retirada. Podes também denunciar a publicação (tema seguinte).'] },

  // ── Denunciar ──────────────────────────────────────────────────────────────────────────────────────────────────────
  { id: 'como-denunciar', tema: 'denunciar', pergunta: 'Como denuncio uma publicação, um comentário ou uma mensagem?', resposta: [
    'Abre o menu (…) do conteúdo e escolhe «Denunciar». Escolhes o motivo e podes acrescentar detalhes. A denúncia é analisada pela equipa e o autor não é informado de quem denunciou.',
    'Numa mensagem, a equipa pode ver a mensagem e o contexto à volta dela (até 20 mensagens antes e depois, de ambos os lados).'] },
  { id: 'motivos', tema: 'denunciar', pergunta: 'Que motivos posso escolher?', resposta: [
    'Menor de idade em conteúdo adulto; conteúdo partilhado sem consentimento; violação de direitos de autor; violência ou ameaças; assédio ou abuso; spam ou burla; conteúdo +18 que não está marcado; ou outro motivo.'] },
  { id: 'depois-de-denunciar', tema: 'denunciar', pergunta: 'O que acontece depois de denunciar?', resposta: [
    'Logo a seguir aparece a confirmação da denúncia. Em alguns casos o conteúdo é retirado temporariamente enquanto a equipa o analisa, e o ecrã diz-to.',
    'Quando a equipa conclui a análise, pode enviar-te uma notificação na app a dizer se tomou medidas ou se, naquele caso, não foi necessária qualquer ação. Analisamos todas as denúncias, mas nem sempre respondemos individualmente. Essa notificação não é garantida nem tem prazo, e não identifica o conteúdo. O autor não é informado de quem denunciou.'] },
];

/**
 * PR 22 — respostas sobre as mensagens prioritárias. FICAM FORA de PERGUNTAS de propósito: só aparecem na Central de Ajuda quando as mensagens prioritárias estão ligadas
 * na plataforma (interruptor global); desligado, a ajuda é exatamente a de sempre (ver pages/ajuda.tsx).
 */
export const PERGUNTAS_PRIORITARIAS: Pergunta[] = [
  { id: 'prioritarias-fas', tema: 'conversas', pergunta: 'O que são mensagens prioritárias? (para fãs)', resposta: [
    'Há criadoras que só deixam escrever quem as segue ou subscreve. Quando uma criadora liga as mensagens prioritárias, quem não lhe pode escrever de graça pode pagar para lhe enviar UMA mensagem de texto (até 500 caracteres). Vês «Enviar mensagem prioritária» com o preço no perfil dela e na conversa.',
    'Pagas o valor ao enviar. O valor não é devolvido, mesmo que a criadora não responda: quem decide responder é a criadora. Enquanto ela não responder não podes enviar outra mensagem prioritária a essa criadora.',
    'A mensagem aparece na conversa com a etiqueta «Prioritária» e o estado «A aguardar resposta», e depois «Respondida». Quando a criadora responde pela primeira vez, a conversa abre e podes escrever-lhe de graça. O valor sai da tua [Carteira](/carteira).'] },
  { id: 'prioritarias-criadoras', tema: 'conversas', pergunta: 'O que são mensagens prioritárias? (para criadoras)', resposta: [
    'Se a tua conta de criadora está verificada, em Definições → Privacidade podes ligar as mensagens prioritárias e escolher o preço (de 50 a 100 000 Kz). Quem não te pode escrever de graça, segundo a regra «Quem pode enviar-te mensagens», pode pagar para te enviar uma mensagem de texto.',
    'Tu decides se respondes. O valor pago não é devolvido ao fã, mesmo que não respondas. Recebes o valor menos a comissão da plataforma, que vês nas Definições ao escolher o preço, e o valor recebido aparece na [Carteira](/carteira) como «Mensagem prioritária recebida».',
    'As mensagens prioritárias por responder aparecem primeiro, na secção «Prioritárias» das Mensagens. Quando respondes pela primeira vez, a conversa abre e o fã passa a poder escrever-te de graça.'] },
];

/** Normaliza para pesquisar: minúsculas e sem acentos. */
export const normalizar = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const textoSemLigacoes = (s: string): string => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
