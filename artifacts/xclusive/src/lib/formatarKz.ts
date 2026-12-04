/**
 * Valores em Kwanzas com o MESMO agrupamento em todo o lado. O português agrupa milhares só a partir de 5 dígitos («1000» mas «10 000»), o que
 * dava listas como «1000 Kz, 2500 Kz, 5000 Kz, 10 000 Kz»; com `useGrouping: 'always'` fica «1 000 Kz, 2 500 Kz, 5 000 Kz, 10 000 Kz».
 * Usar em dinheiro (saldos, preços, gorjetas, carregamentos); contagens (gostos, comentários) ficam como estavam.
 */
export const GRUPO_KZ = { useGrouping: 'always' } as const;
const formato = new Intl.NumberFormat('pt-AO', GRUPO_KZ);
export const formatarNumeroKz = (n: number): string => formato.format(n);
export const formatarKz = (n: number): string => `${formatarNumeroKz(n)} Kz`;
