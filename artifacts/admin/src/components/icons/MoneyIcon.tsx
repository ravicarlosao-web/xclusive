import type { SVGProps } from 'react';

/**
 * Ícone de dinheiro: cifrão dentro de um círculo (arte 200×200; o círculo já faz parte do desenho: não o ponhas dentro de outro círculo).
 * Herda a cor do contexto (currentColor, funciona no modo claro e escuro) e aceita className / width / height. O tamanho vem de quem o usa.
 * Decorativo por omissão (aria-hidden): o nome acessível fica no texto ou botão que o rodeia; passa aria-label/role para o tornar a única indicação.
 *
 * Proporção (PR 20): por omissão a caixa leva a mesma margem interna que os ícones de linha (Lucide: desenho de 20 em 24, ≈ 83 %), por isso, ao MESMO tamanho nominal
 * (h-5 w-5, h-6 w-6…), o aro e o «$» ocupam o mesmo espaço visual que os ícones vizinhos. Com `cheio` o círculo ocupa a caixa toda: só para quando o círculo É o próprio
 * elemento (substitui o círculo de fundo de uma linha de lista ou um distintivo sobre um avatar).
 */
export function MoneyIcon({ cheio = false, ...props }: SVGProps<SVGSVGElement> & { cheio?: boolean }) {
  const decorativo = props['aria-label'] === undefined && props.role === undefined;
  return (
    <svg viewBox={cheio ? '0 0 200 200' : '-20 -20 240 240'} fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden={decorativo ? true : undefined} focusable="false" {...props}>
      <path fill="currentColor" d="M107.5 87.5C102.5 86.25 97.5 83.75 93.75 80C90 78.75 88.75 75 88.75 72.5C88.75 70 90 66.25 92.5 65C96.25 62.5 100 60 103.75 61.25C111.25 61.25 117.5 65 121.25 70L132.5 55C128.75 51.25 125 48.75 121.25 46.25C117.5 43.75 112.5 42.5 107.5 42.5V25H92.5V42.5C86.25 43.75 80 47.5 75 52.5C70 58.75 66.25 66.25 67.5 73.75C67.5 81.25 70 88.75 75 93.75C81.25 100 90 103.75 97.5 107.5C101.25 108.75 106.25 111.25 110 113.75C112.5 116.25 113.75 120 113.75 123.75C113.75 127.5 112.5 131.25 110 135C106.25 138.75 101.25 140 97.5 140C92.5 140 86.25 138.75 82.5 135C78.75 132.5 75 128.75 72.5 125L60 138.75C63.75 143.75 67.5 147.5 72.5 151.25C78.75 155 86.25 158.75 93.75 158.75V175H107.5V156.25C115 155 121.25 151.25 126.25 146.25C132.5 140 136.25 130 136.25 121.25C136.25 113.75 133.75 105 127.5 100C121.25 93.75 115 90 107.5 87.5ZM100 0C45 0 0 45 0 100C0 155 45 200 100 200C155 200 200 155 200 100C200 45 155 0 100 0ZM100 186.25C52.5 186.25 13.75 147.5 13.75 100C13.75 52.5 52.5 13.75 100 13.75C147.5 13.75 186.25 52.5 186.25 100C186.25 147.5 147.5 186.25 100 186.25Z" />
    </svg>
  );
}
