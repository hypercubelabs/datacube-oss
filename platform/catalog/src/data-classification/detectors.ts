// deterministic detectors by value (format + digit verifier) and tips by column name.
// No detector saves the value: receives the text, returns true or false.

const digitsOf = (v: string): string => v.replace(/\D/g, '');
const onlyDigits = (v: string): boolean => /^\d+$/.test(v);

export function luhn(digits: string): boolean {
  if (!onlyDigits(digits) || digits.length < 2) return false;
  let sum = 0, alt = false;
  for (let n = digits.length - 1; n >= 0; n--) {
    let d = digits.charCodeAt(n) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return sum % 10 === 0;
}
/** Weighted modulo 11. Compute sum(digit_i * weight_i) mod 11 and return the check digit, or 0 if the remainder is below 2. */
function mod11(digits: string, weights: number[]): number {
  let sum = 0;
  for (let n = 0; n < weights.length; n++) sum += (digits.charCodeAt(n) - 48) * weights[n]!;
  const r = sum % 11;
  return r < 2 ? 0 : 11 - r;
}
export function validCpf(raw: string): boolean {
  if (!/^(\d{3}\.?\d{3}\.?\d{3}-?\d{2})$/.test(raw)) return false;
  const d = digitsOf(raw);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const first = mod11(d, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  if (first !== d.charCodeAt(9) - 48) return false;
  return mod11(d, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) === d.charCodeAt(10) - 48;
}
export function validCnpj(raw: string): boolean {
  if (!/^(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})$/.test(raw)) return false;
  const d = digitsOf(raw);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  if (mod11(d, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) !== d.charCodeAt(12) - 48) return false;
  return mod11(d, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === d.charCodeAt(13) - 48;
}
export function validPis(raw: string): boolean {
  if (!/^(\d{3}\.?\d{5}\.?\d{2}-?\d)$/.test(raw)) return false;
  const d = digitsOf(raw);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  return mod11(d, [3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === d.charCodeAt(10) - 48;
}
export function validCns(raw: string): boolean {
  const d = raw.replace(/\s/g, '');
  if (!/^[1289]\d{14}$/.test(d) && !/^[7]\d{14}$/.test(d)) return false;
  let sum = 0;
  for (let n = 0; n < 15; n++) sum += (d.charCodeAt(n) - 48) * (15 - n);
  return sum % 11 === 0;
}
export function validTituloEleitor(raw: string): boolean {
  const d = digitsOf(raw);
  if (!/^\d{12}$/.test(raw.replace(/[\s.]/g, '')) || d.length !== 12) return false;
  const uf = Number(d.slice(8, 10));
  if (uf < 1 || uf > 28) return false;
  let s1 = 0;
  for (let n = 0; n < 8; n++) s1 += (d.charCodeAt(n) - 48) * (n + 2);
  let dv1 = s1 % 11; if (dv1 === 10) dv1 = 0;
  if (uf === 1 || uf === 2) { if (s1 % 11 === 0) dv1 = 1; }
  if (dv1 !== d.charCodeAt(10) - 48) return false;
  const s2 = (d.charCodeAt(8) - 48) * 7 + (d.charCodeAt(9) - 48) * 8 + dv1 * 9;
  let dv2 = s2 % 11; if (dv2 === 10) dv2 = 0;
  return dv2 === d.charCodeAt(11) - 48;
}
export function validIban(raw: string): boolean {
  const iban = raw.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const val = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of val) rem = (rem * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}
export function validCreditCard(raw: string): boolean {
  if (!/^\d{4}([ -]?\d{4}){2,3}(\d{1,3})?$/.test(raw)) return false;
  const d = digitsOf(raw);
  if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d)) return false;
  return luhn(d);
}
export function validImei(raw: string): boolean {
  if (!/^\d{2}[ -]?\d{6}[ -]?\d{6}[ -]?\d$/.test(raw) && !/^\d{15}$/.test(raw)) return false;
  return luhn(digitsOf(raw));
}
export function validIpv4(v: string): boolean {
  const parts = v.split('.');
  return parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}
export function validIpv6(v: string): boolean {
  if (!/^[0-9a-fA-F:.]+$/.test(v) || !v.includes(':') || v.includes(':::')) return false;
  const doubled = v.split('::');
  if (doubled.length > 2) return false;
  const groups = v.split(':').filter(Boolean);
  if (groups.some(g => !/^[0-9a-fA-F]{1,4}$/.test(g) && !validIpv4(g))) return false;
  return doubled.length === 2 ? groups.length < 8 : v.split(':').length === 8;
}
export function validSsn(raw: string): boolean {
  const m = /^(\d{3})-?(\d{2})-?(\d{4})$/.exec(raw);
  if (!m) return false;
  const area = Number(m[1]);
  return area !== 0 && area !== 666 && area < 900 && m[2] !== '00' && m[3] !== '0000';
}
export function validItin(raw: string): boolean {
  const m = /^(9\d{2})-?(\d{2})-?(\d{4})$/.exec(raw);
  if (!m) return false;
  const g = Number(m[2]);
  return (g >= 50 && g <= 65) || (g >= 70 && g <= 88) || (g >= 90 && g <= 92) || (g >= 94 && g <= 99);
}
export function validCaSin(raw: string): boolean {
  if (!/^\d{3}[ -]?\d{3}[ -]?\d{3}$/.test(raw)) return false;
  const d = digitsOf(raw);
  return d[0] !== '8' && luhn(d);
}
export function validNhs(raw: string): boolean {
  if (!/^\d{3}[ -]?\d{3}[ -]?\d{4}$/.test(raw)) return false;
  const d = digitsOf(raw);
  let sum = 0;
  for (let n = 0; n < 9; n++) sum += (d.charCodeAt(n) - 48) * (10 - n);
  let check = 11 - (sum % 11);
  if (check === 11) check = 0;
  return check !== 10 && check === d.charCodeAt(9) - 48;
}
export function validDniEs(raw: string): boolean {
  const m = /^(\d{8})-?([A-Za-z])$/.exec(raw);
  return !!m && 'TRWAGMYFPDXBNJZSQVHLCKE'[Number(m[1]) % 23] === m[2]!.toUpperCase();
}
export function validBsn(raw: string): boolean {
  if (!/^\d{9}$/.test(raw)) return false;
  let sum = 0;
  for (let n = 0; n < 8; n++) sum += (raw.charCodeAt(n) - 48) * (9 - n);
  sum -= raw.charCodeAt(8) - 48;
  return sum !== 0 && sum % 11 === 0;
}
export function validZaId(raw: string): boolean {
  if (!/^\d{13}$/.test(raw)) return false;
  const month = Number(raw.slice(2, 4)), day = Number(raw.slice(4, 6));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && luhn(raw);
}
export function validCnResidentId(raw: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(raw)) return false;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  let sum = 0;
  for (let n = 0; n < 17; n++) sum += (raw.charCodeAt(n) - 48) * weights[n]!;
  return '10X98765432'[sum % 11] === raw[17]!.toUpperCase();
}
export function validSeNumber(raw: string): boolean {
  const m = /^(?:\d{2})?(\d{6})[-+]?(\d{4})$/.exec(raw);
  if (!m) return false;
  const month = Number(m[1]!.slice(2, 4)), day = Number(m[1]!.slice(4, 6)) % 60;
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && luhn(m[1]! + m[2]!);
}
export function validAadhaar(raw: string): boolean {
  const d = raw.replace(/\s/g, '');
  if (!/^[2-9]\d{11}$/.test(d)) return false;
  // Verhoeff
  const dTable = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
  const pTable = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
  let c = 0;
  const reversed = [...d].reverse();
  for (let n = 0; n < reversed.length; n++) c = dTable[c]![pTable[n % 8]![Number(reversed[n])]!]!;
  return c === 0;
}
export function validCoordinatePair(v: string): boolean {
  const m = /^\s*(-?\d{1,3}\.\d{3,})\s*[,;]\s*(-?\d{1,3}\.\d{3,})\s*$/.exec(v);
  return !!m && Math.abs(Number(m[1])) <= 90 && Math.abs(Number(m[2])) <= 180;
}
export function validDateText(v: string): boolean {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(v), br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  let y: number, m: number, d: number;
  if (iso) { y = Number(iso[1]); m = Number(iso[2]); d = Number(iso[3]); }
  else if (br) { d = Number(br[1]); m = Number(br[2]); y = Number(br[3]); }
  else return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const when = new Date(Date.UTC(y, m - 1, d));
  return when.getUTCMonth() === m - 1 && y >= 1900 && y <= new Date().getUTCFullYear();
}

export type ValueDetector = (value: string, nameHinted: boolean) => boolean;
const re = (pattern: RegExp): ValueDetector => v => pattern.test(v);
const reNamed = (pattern: RegExp): ValueDetector => (v, hinted) => hinted && pattern.test(v);

/** Detectors by value. Order = tiebreaker (more specific first). */
export const valueDetectors: Array<[string, ValueDetector]> = [
  ['class.email_address', re(/^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/)],
  ['class.br_cnpj', v => validCnpj(v)],
  ['class.br_cpf', v => validCpf(v)],
  ['class.br_pis', (v, h) => h ? validPis(v) : /[.-]/.test(v) && validPis(v)],
  ['class.br_cns', v => validCns(v)],
  ['class.br_titulo_eleitor', (v, h) => h && validTituloEleitor(v)],
  ['class.br_rg', (v, h) => /^\d{1,2}\.\d{3}\.\d{3}-[\dXx]$/.test(v) || h && /^\d{7,9}[\dXx]?$/.test(v.replace(/[.-]/g, ''))],
  ['class.credit_card', v => validCreditCard(v)],
  ['class.iban_code', v => validIban(v)],
  ['class.imei', (v, h) => h ? validImei(v) : /[ -]/.test(v) && validImei(v)],
  ['class.ip_address', v => validIpv4(v) || validIpv6(v)],
  ['class.mac_address', re(/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/)],
  ['class.url', re(/^https?:\/\/[^\s/$.?#][^\s]*$/i)],
  ['class.geo_coordinates', v => validCoordinatePair(v)],
  ['class.us_ssn', v => /[- ]/.test(v) ? validSsn(v.replace(/ /g, '-')) : false],
  ['class.us_itin', v => /-/.test(v) && validItin(v)],
  ['class.ca_social_insurance_number', (v, h) => (h || /[ -]/.test(v)) && validCaSin(v)],
  ['class.uk_nhs', (v, h) => (h || /[ -]/.test(v)) && validNhs(v)],
  ['class.uk_nino', re(/^(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]$/)],
  ['class.es_dni', v => validDniEs(v)],
  ['class.nl_bsn', (v, h) => h && validBsn(v)],
  ['class.za_id_number', (v, h) => h && validZaId(v)],
  ['class.cn_resident_id', v => validCnResidentId(v)],
  ['class.se_personnummer', (v, h) => (h || /[-+]/.test(v)) && validSeNumber(v)],
  ['class.in_aadhaar', (v, h) => (h || /^\d{4} \d{4} \d{4}$/.test(v)) && validAadhaar(v)],
  ['class.in_pan', re(/^[A-Z]{5}\d{4}[A-Z]$/)],
  ['class.mx_curp', re(/^[A-Z]{4}\d{6}[HM][A-Z]{2}[B-DF-HJ-NP-TV-Z]{3}[A-Z0-9]\d$/)],
  ['class.mx_rfc', re(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/)],
  ['class.sg_nric', re(/^[STFGM]\d{7}[A-Z]$/)],
  ['class.it_codice_fiscale', re(/^[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]$/i)],
  ['class.ae_emirates_id', re(/^784-?\d{4}-?\d{7}-?\d$/)],
  ['class.dk_cpr', reNamed(/^\d{6}-?\d{4}$/)],
  ['class.uk_sort_code', reNamed(/^\d{2}-\d{2}-\d{2}$/)],
  ['class.swift_code', reNamed(/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/)],
  ['class.vin', v => /^[A-HJ-NPR-Z0-9]{17}$/.test(v) && /\d/.test(v) && /[A-Z]/.test(v)],
  ['class.license_plate', re(/^[A-Z]{3}-?\d[A-Z0-9]\d{2}$/)],
  ['class.phone_number', (v, h) => {
    if (!/^\+?[\d\s().-]{8,20}$/.test(v)) return false;
    const n = digitsOf(v).length;
    if (n < 8 || n > 15) return false;
    return h || /^\+/.test(v) || /^\(\d{2,3}\)/.test(v) || /^\d{2,3}[ .-]\d{4,5}[ .-]\d{4}$/.test(v);
  }],
  ['class.date_of_birth', (v, h) => h && validDateText(v)],
  ['class.medical_date', (v, h) => h && validDateText(v)],
  ['class.card_expiration_date', (v, h) => h && /^(0[1-9]|1[0-2])\/(\d{2}|\d{4})$/.test(v)],
];
export const valueDetectorMap = new Map(valueDetectors);

/** Tips by column name (normalized: lowercase, no accent, separators as "_"). */
const nameHintList: Array<[string, RegExp]> = [
  ['class.email_address', /(^|_)(e?_?mail|email|correio)(_|$)/],
  ['class.br_cpf', /(^|_)cpf(_|$)/], ['class.br_cnpj', /(^|_)cnpj(_|$)/], ['class.br_pis', /(^|_)(pis|pasep|nis|nit)(_|$)/],
  ['class.br_cns', /(^|_)(cns|cartao_sus|cartao_nacional_saude)(_|$)/], ['class.br_titulo_eleitor', /titulo_(de_)?eleitor|(^|_)(titulo|voter)(_|$)/],
  ['class.br_rg', /(^|_)(rg|identidade|registro_geral)(_|$)/],
  ['class.credit_card', /(cartao|credit_?card|card_?(number|num|no)|cc_?num|(^|_)pan(_|$))/],
  ['class.iban_code', /iban/], ['class.imei', /imei/], ['class.ip_address', /(^|_)(ip|ipv4|ipv6|endereco_ip|ip_address)(_|$)/],
  ['class.mac_address', /(^|_)mac(_|$)/], ['class.url', /(^|_)(url|link|site|website)(_|$)/],
  ['class.geo_coordinates', /(^|_)(lat|latitude|lon|lng|longitude|coordenadas?|coordinates?|geo)(_|$)/],
  ['class.phone_number', /(^|_)(phone|telefone|celular|fone|tel|mobile|whatsapp)(_|$)/],
  ['class.date_of_birth', /(nascimento|birth|dob|data_nasc|dt_nasc|born)/],
  ['class.name', /(^|_)(nome|name|first_name|last_name|sobrenome|full_name|nome_completo|primeiro_nome|surname)(_|$)/],
  ['class.gender', /(^|_)(sexo|genero|gender|sex)(_|$)/], ['class.age', /(^|_)(idade|age)(_|$)/],
  ['class.street_address', /(endereco|logradouro|rua|street|address|bairro|avenida)/], ['class.location', /(^|_)(cidade|city|estado|state|pais|country|municipio|location|localizacao|cep|zip|postal)(_|$)/],
  ['class.compensation', /(salario|salary|remuneracao|compensation|wage|renda|income)/], ['class.credit_score', /(credit_score|score_credito|score)/],
  ['class.marital_status', /(estado_civil|marital)/], ['class.ethnicity', /(etnia|raca|ethnicity|race)/],
  ['class.religious_belief', /(religiao|religion)/], ['class.political_opinion', /(partido|politic)/], ['class.sexual_orientation', /(orientacao_sexual|sexual_orientation)/],
  ['class.health_data', /(diagnostico|diagnosis|doenca|cid10?|cid_|health|saude|condicao_medica|medication|medicamento)/],
  ['class.medical_record_number', /(prontuario|medical_record|mrn)/], ['class.disability_data', /(deficiencia|disability)/],
  ['class.biometric_data', /(biometri|impressao_digital|fingerprint|facial)/], ['class.genetic_data', /(genetic|genoma|dna)/],
  ['class.passport', /(passaporte|passport)/], ['class.driver_license', /(cnh|habilitacao|driver_?s?_?licen[cs]e|carteira_motorista)/],
  ['class.bank_number', /(conta_?(bancaria|corrente)?|bank_account|account_number|agencia|numero_conta)/],
  ['class.license_plate', /(placa|license_plate|plate)/], ['class.vin', /(chassi|vin)/],
  ['class.secret', /(password|senha|secret|token|api_?key|chave_?api|private_?key)/],
  ['class.swift_code', /(swift|bic)/], ['class.uk_sort_code', /sort_?code/],
  ['class.residency_status', /(residencia|residency|visto|visa)/], ['class.employment_status', /(situacao_empregaticia|employment)/],
  ['class.criminal_background', /(antecedentes|criminal)/], ['class.trade_union_membership', /(sindicato|trade_union)/],
  ['class.card_expiration_date', /(validade|expiration|expiry|exp_date)/], ['class.card_security_code', /(cvv|cvc|security_code|codigo_seguranca)/],
  ['class.card_pin', /(^|_)pin(_|$)/], ['class.us_ssn', /(^|_)ssn(_|$)|social_security/], ['class.us_itin', /(^|_)itin(_|$)/],
  ['class.health_plan_beneficiary_number', /(beneficiario|beneficiary|plano_saude)/], ['class.medical_license', /(crm|medical_licen)/],
];
export const nameHints = new Map<string, RegExp[]>();
for (const [key, pattern] of nameHintList) nameHints.set(key, [...(nameHints.get(key) ?? []), pattern]);

export function normalizeColumnName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}
export function hintedClasses(columnName: string): Set<string> {
  const normalized = normalizeColumnName(columnName), found = new Set<string>();
  for (const [key, patterns] of nameHints) if (patterns.some(p => p.test(normalized))) found.add(key);
  return found;
}
/** Classes without their own format: only the column name (and, when there is, a simple value plausibility test). */
export const nameOnlyPlausible: Record<string, (value: string) => boolean> = {
  'class.gender': v => /^(m|f|masc(ulino)?|fem(inino)?|male|female|homem|mulher|outro|other|nb|non[- ]?binary|n[aã]o[- ]bin[aá]rio)$/i.test(v.trim()),
  'class.age': v => /^\d{1,3}$/.test(v.trim()) && Number(v) <= 120,
  'class.name': v => /^[\p{L}][\p{L}'. -]{1,80}$/u.test(v.trim()) && !/\d/.test(v),
  'class.marital_status': v => /^(solteir|casad|divorciad|viuv|uni[aã]o|single|married|divorced|widow|separad)/i.test(v.trim()),
  'class.credit_score': v => /^\d{1,4}$/.test(v.trim()),
  'class.compensation': v => /^-?\d+([.,]\d+)?$/.test(v.trim()),
  'class.card_security_code': v => /^\d{3,4}$/.test(v.trim()),
  'class.card_pin': v => /^\d{4,6}$/.test(v.trim()),
};
