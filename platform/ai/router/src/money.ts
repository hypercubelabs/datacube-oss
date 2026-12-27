// Exact money: Decimal text turns whole from 10^-12 USD (BigInt). Never floating point.
import { RouteRefusal } from './errors.ts';

const scale = 12;
const unit = 10n ** BigInt(scale);
const pattern = /^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$/;

/** Decimal without signal, up to 12 houses, up to 128 characters. Anything else is refused (no permissive default value). */
export function money(value: unknown): bigint {
  if (typeof value !== 'string' || value.length > 128 || !pattern.test(value)) throw new RouteRefusal('invalid_money');
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * unit + BigInt(fraction.padEnd(scale, '0'));
}

export interface Price {
  inputPerMillion: string | null;
  outputPerMillion: string | null;
}

/** Cost in units of 10^-12 USD times 10^6 (price is per million tokens): divide by 10^6 to get 10^-12 USD. */
export function scaledCost(price: Price, inputTokens: number, outputTokens: number): bigint {
  return money(price.inputPerMillion) * BigInt(inputTokens) + money(price.outputPerMillion) * BigInt(outputTokens);
}

/** Cost is in budget? Compares in same factor (budget in USD times 10^6). */
export function withinBudget(cost: bigint, budgetUsd: string): boolean {
  return cost <= money(budgetUsd) * 1_000_000n;
}

/** Cost in USD as decimal in text (no scientific notation; zeros to the right of cut fraction). */
export function usd(cost: bigint): string {
  const micro = 10n ** BigInt(scale + 6);
  const whole = cost / micro;
  const fraction = (cost % micro).toString().padStart(scale + 6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}
