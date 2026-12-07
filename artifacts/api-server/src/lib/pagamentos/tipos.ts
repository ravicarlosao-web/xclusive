/**
 * Abstração de «fornecedor de pagamento» para o carregamento de saldo (PR 1 do plano Sellorapay). SÓ ENTRADAS: nunca há reembolsos pela nossa parte.
 * Define o contrato comum (criar, consultar, verificar o webhook, interpretar o evento) e os estados NORMALIZADOS. Cada fornecedor tem um adaptador que traduz o seu formato para isto.
 *
 * Regra de ouro (herdada da kursiPay): o corpo de um webhook NUNCA decide um crédito. Só `consultar()` (GET autoritativo ao fornecedor) alimenta `aplicarPagamento`.
 * Valores em Kz (número; no máximo 2 casas decimais): a conversão exata para cêntimos inteiros faz-se em ./valores.ts.
 */

/** Fornecedores conhecidos. Têm de coincidir com os CHECK de pagamentos_externos, pagamento_eventos e topup_requests.fornecedor. */
export const FORNECEDORES = ["kursipay", "sellorapay"] as const;
export type FornecedorId = (typeof FORNECEDORES)[number];
export const ehFornecedor = (x: unknown): x is FornecedorId => typeof x === "string" && (FORNECEDORES as readonly string[]).includes(x);

/** Estados normalizados de um pagamento no fornecedor. Qualquer estado desconhecido de um fornecedor mapeia-se para «pending» (que nunca credita). */
export const ESTADOS_PAGAMENTO = ["pending", "completed", "failed", "expired"] as const;
export type EstadoPagamento = (typeof ESTADOS_PAGAMENTO)[number];

export type MetodoPagamento = "multicaixa_express" | "reference";
export const METODOS_PAGAMENTO: readonly MetodoPagamento[] = ["multicaixa_express", "reference"];

/** O que um fornecedor CONFIRMA sobre um pagamento (resultado de consultar()). Valores em Kz. */
export interface PagamentoNormalizado {
  idExterno: string;
  estado: EstadoPagamento;
  /** Valor bruto pago, em Kz. */
  valor: number;
  /** A NOSSA referência interna (XCL-…) tal como o fornecedor a devolve; null se não vier. */
  referencia: string | null;
  /** Taxa cobrada pelo fornecedor (Kz), se o fornecedor a reportar. NUNCA calculada por nós. */
  fee?: number;
  /** Líquido depois da taxa (Kz), se o fornecedor o reportar. */
  net?: number;
  /** Percentagem da taxa (ex. 10), se o fornecedor a reportar. */
  feePercent?: number;
  /** O fornecedor diz que é um pagamento REAL (não de teste). `false` nunca credita (vai para revisão); ausente = o fornecedor não tem esta noção (kursiPay). */
  livemode?: boolean;
  /** Moeda do pagamento (a Sellorapay devolve «AOA»): se vier e não for AOA, nunca credita (vai para revisão). */
  moeda?: string;
  /** Só para mostrar ao utilizador (Referência Multicaixa): nunca decidem um crédito. */
  entidade?: string;
  referenciaMulticaixa?: string;
  validaAte?: Date;
}

export interface PedidoCriar {
  /** Id interno do carregamento (topup_requests.id). Um repetir da MESMA criação tem de reutilizar a mesma chave de idempotência do fornecedor, derivada daqui ou da referência. */
  carregamentoId: number;
  /** A NOSSA referência interna (XCL-xxxxxxxx), enviada ao fornecedor para a poder devolver. */
  referencia: string;
  valorKz: number;
  metodo: MetodoPagamento;
  /** Só no Multicaixa Express: o telefone como o utilizador o escreveu. O adaptador valida e normaliza; nunca se guarda nem se regista inteiro. */
  telefone?: string;
}

export interface ResultadoCriarPagamento {
  idExterno: string;
  estado: EstadoPagamento;
  /** Referência Multicaixa: podem chegar mais tarde (webhook ou consulta). */
  entidade?: string;
  referenciaMulticaixa?: string;
  validaAte?: Date;
  /** Telefone MASCARADO devolvido pelo fornecedor, se o devolver. */
  telefoneMascarado?: string;
}

/** Evento de webhook já verificado, em forma normalizada. */
export interface EventoNormalizado {
  /** Id estável do evento (a mesma repetição traz o mesmo id): chave de deduplicação. */
  eventoId: string;
  tipo: string;
  idExterno: string | null;
  /** O estado que o tipo de evento sugere (só uma dica para saber o que consultar; o que decide é consultar()). */
  estadoSugerido?: EstadoPagamento;
  /** true = evento sem efeito financeiro (ex.: o teste do painel do fornecedor, payout, created): responde-se 200 e nunca se credita. */
  ignorar: boolean;
}

export type CabecalhosHttp = Record<string, string | string[] | undefined>;

export interface ProvedorPagamento {
  readonly id: FornecedorId;
  /** Há chave e segredo de webhook válidos neste servidor? (sem isto as rotas do fornecedor respondem 503) */
  configurado(): boolean;
  /** Valor mínimo do FORNECEDOR em Kz (o piso: a definição por fornecedor, no admin, nunca desce abaixo disto). */
  readonly minimoProvedor: number;
  criar(pedido: PedidoCriar): Promise<ResultadoCriarPagamento>;
  /** GET autoritativo ao fornecedor. É a única fonte de verdade para creditar. */
  consultar(idExterno: string): Promise<PagamentoNormalizado>;
  /** Assinatura do webhook sobre o corpo CRU. false = recusar (400) sem processar. */
  verificarWebhook(corpoCru: Buffer, cabecalhos: CabecalhosHttp): boolean;
  /** Interpreta o corpo JÁ verificado. null = formato irreconhecível (recusar). */
  interpretarEvento(corpo: unknown): EventoNormalizado | null;
  /** (Opcional) pagamentos que o fornecedor criou com a NOSSA referência (XCL-…): liga o id quando a resposta à criação se perdeu. Lista vazia = não criou nada. */
  listarPorReferencia?(referencia: string): Promise<PagamentoNormalizado[]>;
}
