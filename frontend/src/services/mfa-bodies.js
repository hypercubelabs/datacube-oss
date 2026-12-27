// Management MFA (DAT-272, SET-06): what the screen sends to BFF and how it shows refusals. Pure, without DOM, for the test of bodies.
import {t} from '../core/i18n.js';
import {qrMatrix, qrSvgPath} from '../ui/qr-code.js';

/** 6 digit code (spaces missing) or recovery code (with or without hyphens, any box), in the format that BFF accepts. */
export function mfaCode(raw) {
  const text = String(raw ?? '').trim(), digits = text.replace(/\s/g, ''), plain = text.replace(/[\s-]/g, '').toLowerCase();
  if (/^\d{6}$/.test(digits)) return digits;
  if (/^[a-z2-7]{16}$/.test(plain)) return plain.match(/.{4}/g).join('-');
  throw new Error(t('mfa.invalidShape'));
}
export function mfaError(error) {
  if (error?.code === 'mfa_locked' || error?.status === 429) return t('mfa.locked');
  if (error?.code === 'invalid_code') return t('mfa.invalidCode');
  if (error?.status === 400) return t('mfa.invalidShape');
  if (error?.code === 'mfa_unavailable') return t('mfa.unavailable');
  return t('mfa.failed');
}
/** The configuration key in groups of 4, as the applications show; space does not change the secret. */
export const setupKeyGroups = secret => (String(secret ?? '').match(/.{1,4}/g) ?? []).join(' ');
/** Only the otpauth link that BFF mounts becomes clickable link: no arbitrary scheme coming from the answer. */
export const isOtpauth = uri => typeof uri === 'string' && /^otpauth:\/\/totp\/[A-Za-z0-9%._~-]+\?secret=[A-Z2-7]{16,64}&issuer=Datacube&algorithm=SHA1&digits=6&period=30$/.test(uri);
export const recoveryFile = codes => `${t('mfa.codesFile')}\n\n${codes.join('\n')}\n`;
/** QR code of the otpauth link, generated in the browser (no external service sees the secret). Only the link that BFF mounts turns QR. */
export function otpauthQr(uri) {
  if (!isOtpauth(uri)) return null;
  return qrSvgPath(qrMatrix(uri));
}
