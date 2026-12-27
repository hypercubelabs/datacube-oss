// Fixed key rules and tag values (DAT-102 G1): same validation for governed and common tags.
import { classCatalog } from './data-classification/classes.ts';
export const tagKeyMessage = 'Tag key cannot include . = < > % & ? \\ or leading/trailing spaces';
const forbidden = /[.=<>%&?\\*/\u0000-\u001f\u007f]/u;
export const reservedPrefix = /^(?:system|class|ai)\./u;
/** Common or governed tag key: up to 256, capital sensitive, no `. = < > % & ? \ * /`, no ASCII control and no space at the tips. */
export function validTagKey(key: string): boolean {
  if (key.length === 0 || [...key].length > 256 || key !== key.trim()) return false;
  const body = reservedPrefix.test(key) ? key.replace(reservedPrefix, '') : key;
  return body.length > 0 && !forbidden.test(body);
}
export const validTagValue = (value: string): boolean => [...value].length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);

export interface SystemTag { description: string; allowedValues: string[] | null }
const cls = (description: string): SystemTag => ({ description, allowedValues: null });
/** System tags: reserved keys of the platform, not editable or deleteable. `class.*` brand rating and takes no value. */
const builtInSystemTags = new Map<string, SystemTag>([
  ['system.certification_status', { description: 'Certification status of the asset', allowedValues: ['certified', 'deprecated'] }],
  ['ai.model_creator', cls('Organization that created the model')],
  ['ai.model_family', cls('Model family')],
  ['class.br_cpf', cls('Brazilian individual taxpayer registry (CPF)')],
  ['class.br_cnpj', cls('Brazilian company taxpayer registry (CNPJ)')],
  ['class.br_rg', cls('Brazilian identity card number (RG)')],
  ['class.br_cns', cls('Brazilian national health card number (CNS)')],
  ['class.br_pis', cls('Brazilian social integration program number (PIS)')],
  ['class.br_titulo_eleitor', cls('Brazilian voter registration number')],
  ['class.email_address', cls('Email address')],
  ['class.phone_number', cls('Phone number')],
  ['class.name', cls('Person name')],
  ['class.location', cls('Physical address or location')],
  ['class.ip_address', cls('IP address')],
  ['class.credit_card', cls('Credit card number')],
  ['class.date_of_birth', cls('Date of birth')],
  ['class.iban_code', cls('International bank account number')],
  ['class.us_ssn', cls('US social security number')],
]);
// All the classes of Data Classification (DAT-104) are system tags `class.*`, without value; the above descriptions prevail.
for (const c of classCatalog) if (!builtInSystemTags.has(c.key)) builtInSystemTags.set(c.key, cls(c.name));
export const systemTags: ReadonlyMap<string, SystemTag> = builtInSystemTags;
export const isSystemTagKey = (key: string): boolean => systemTags.has(key);
/** Accepted value for a system tag: certification has fixed list; `class.*` does not take value; `ai.*` accepts short free text. */
export function validSystemValue(key: string, value: string | undefined): boolean {
  const tag = systemTags.get(key);
  if (!tag) return false;
  if (tag.allowedValues) return value !== undefined && tag.allowedValues.includes(value);
  if (key.startsWith('class.')) return value === undefined || value === '';
  return value === undefined || validTagValue(value);
}
