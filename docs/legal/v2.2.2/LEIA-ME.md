# Textos legais v2.2.2

Em vigor para **Termos e Condições de Utilização** e **Política de Privacidade** (`LEGAL_DOCS` com a versão `2.2.2`). A **Política de Cookies** não mudou: continua na v2.2.1 (`../v2.2.1`, `LEGAL_DOCS.cookies` = `2.2.1`). Os outros documentos públicos estão na v2.3 (`../v2.3`) e o Modelo de Consentimento de Terceiros na v1.1 (`../v1.1`). Os Termos e a Privacidade da v2.2.1 ficam na pasta `../v2.2.1` só como histórico (já não são gerados nem importados).

## O que mudou face à v2.2.1 (exatamente isto, e nada mais)
Versão de **conteúdo**: o número de telemóvel pedido no carregamento de saldo por Multicaixa Express. Texto dado pelo dono do produto como o do advogado, copiado sem alterar uma palavra. Os restantes parágrafos, a numeração e a ordem são os da v2.2.1.

**Política de Privacidade**
- Secção 2 («Dados recolhidos»): a frase «A Xclusive não recolhe, neste momento, número de telefone, morada ou comprovativo de morada.» passa a ser «A Xclusive pode recolher o número de telemóvel do utilizador exclusivamente quando este solicita o carregamento de saldo através de Multicaixa Express. O número é comunicado ao prestador de serviços de pagamento para permitir a autorização da operação na aplicação Multicaixa Express. A Xclusive não conserva o número completo, guardando apenas uma versão mascarada para identificação da transação, segurança, prevenção de fraude e resolução de disputas. A Xclusive não recolhe, neste momento, morada ou comprovativo de morada.»
- Secção 6 («Partilha e transferências internacionais»): o 1.º parágrafo é substituído («… antifraude, suporte, consultores e prestadores de serviços de pagamento, apenas na medida necessária à prestação do serviço, processamento de pagamentos, prevenção de fraude e cumprimento de obrigações legais.») e inserido, logo a seguir, um parágrafo novo («Para carregamentos de saldo através de Multicaixa Express, … KursiPay e Sellorapay, …»).

**Termos e Condições**
- Artigo 4.º («Saldo, pagamentos e comissão»): o 1.º parágrafo é substituído («Os utilizadores podem carregar saldo em Kwanzas (AOA) para a carteira Xclusive, através dos métodos de pagamento disponibilizados na plataforma, incluindo Multicaixa Express.») e inserido, logo a seguir, um parágrafo novo («Quando o carregamento é efetuado através de Multicaixa Express, o utilizador deve indicar o número de telemóvel … resolução de disputas.»).

Nos dois documentos, a linha de versão passa de «Versão 2.2.1 • …» a «Versão 2.2.2 • …». O texto integral está nos `*.json` e é conferido, caractere a caractere, pela suite `legal-v222` (repositório de testes).

## Como foram feitos os `originais/*.docx`
Os dois `.docx` desta pasta foram **derivados** dos da v2.2.1 (`../v2.2.1/originais`), alterando só `word/document.xml` (o número da versão na linha de versão e os parágrafos acima); todos os outros ficheiros do `.docx` são iguais, byte a byte, aos da v2.2.1. **Não são ficheiros enviados pelo advogado.** Quando existirem os `.docx` finais do advogado para a v2.2.2, substituem-se aqui e corre-se `node scripts/legal/docx-para-json.mjs`; a verificação falha se o texto divergir do esperado.

- `*.json` são **gerados** por `node scripts/legal/docx-para-json.mjs` (`pnpm legal:gerar`). `alteracoes.json`: SEM alterações ao texto do advogado nesta versão além das acima (que estão já nos `.docx`).
- Data de entrada em vigor: **não foi decidida nem alterada**. Mantém-se o marcador «Data de entrada em vigor: [dia do lançamento público]» do advogado, mapeado para a data de `../data-entrada-em-vigor.json` (15/11/2026), pela mesma regra da v2.2.1; `atualizadoEm` de `LEGAL_DOCS` e o `lastmod` do sitemap ficam como estavam.
