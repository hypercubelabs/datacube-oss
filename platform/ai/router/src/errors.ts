// Router refusals. Each code has a fixed Portuguese message for those who call in process (logs, tests, Tess);
// the HTTP client receives only contract status and code (see `refusalOf` in refusal.ts).
export type RefusalCode =
  | 'invalid_configuration'
  | 'invalid_money'
  | 'invalid_request'
  | 'policy_unavailable'
  | 'policy_changed'
  | 'no_allowed_candidate'
  | 'decider_disabled'
  | 'secret_unavailable'
  | 'destination_denied'
  | 'attempts_exhausted'
  | 'adapter_unavailable'
  | 'rate_limited'
  | 'guardrail_blocked'
  | 'guardrail_unavailable'
  | 'provider_rejected';

const messages: Record<RefusalCode, string> = {
  invalid_configuration: 'configuração de roteamento inválida: nada foi enviado',
  invalid_money: 'valor monetário inválido (decimal sem sinal, até 12 casas)',
  invalid_request: 'pedido de roteamento inválido',
  policy_unavailable: 'sem autorização vigente para rotear: sessão revogada, vencida, de outro escopo ou política inexistente',
  policy_changed: 'a política, o modelo ou o destino mudou durante a espera: a escolha foi invalidada e nenhum dado foi usado',
  no_allowed_candidate: 'nenhum modelo permitido para este pedido: política, região, retenção, classificação, janela de contexto e orçamento foram aplicados',
  decider_disabled: 'Jev, OpenAI Decisions e o modo automático estão desligados nesta versão (F2): só valem o modo fixo e as regras determinísticas',
  secret_unavailable: 'a chave do provedor não está disponível no cofre de segredos',
  destination_denied: 'destino fora do que a instalação permite para este tipo de provedor',
  attempts_exhausted: 'todos os candidatos permitidos falharam ou o limite de tentativas acabou',
  adapter_unavailable: 'sem adaptador configurado para este tipo de provedor',
  rate_limited: 'limite de chamadas ou de tokens por minuto do endpoint atingido: nada foi enviado',
  guardrail_blocked: 'bloqueado pelo AI Guardrails do endpoint: o conteúdo não foi enviado nem devolvido',
  guardrail_unavailable: 'o classificador de segurança do AI Guardrails falhou: por segurança o conteúdo não foi enviado nem devolvido',
  provider_rejected: 'o provedor do modelo recusou o pedido',
};

/** `no_allowed_candidate` detail when only the context window barred the models. */
export const contextDetail = 'context';

export class RouteRefusal extends Error {
  readonly code: RefusalCode;
  /** Only in `rate_limited`: seconds until the limit window is over. */
  readonly retryAfterSeconds: number | undefined;
  /** Fixed detail label (e.g. `pii` or `safety` in guardrail_blocked); never input value. */
  readonly detail: string | undefined;
  /** Only in `provider_rejected`: the text of the provider, already written, to return to the person who ordered it. Outside the error message, which goes to log. */
  readonly providerMessage: string | null;
  /** Only in `provider_rejected`: the status the provider returned. */
  readonly providerStatus: number | null;
  constructor(code: RefusalCode, detail?: string, retryAfterSeconds?: number, provider?: { status: number | null; message: string | null }) {
    // Detail is always a fixed code label (field name or class), never entry value, key or prompt text.
    super(detail ? `${messages[code]} [${detail}]` : messages[code]);
    this.name = 'RouteRefusal';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.detail = detail;
    this.providerMessage = provider?.message ?? null;
    this.providerStatus = provider?.status ?? null;
  }
}
