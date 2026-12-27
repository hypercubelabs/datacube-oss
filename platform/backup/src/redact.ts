// Takes out an error message the secrets that the restore tool read (administration database URL, storage keys). PostgreSQL driver
// and S3 client can repeat the URL or key in the message; the tool only prints what has passed through here.
const mask = '[REDIGIDO]';

/** The values to hide for a secret: it's whole and, if it's a password URL, the password (as it is and decoded). */
export function secretForms(secret: string): string[] {
  const forms = new Set<string>();
  if (secret.length >= 4) forms.add(secret);
  try {
    const url = new URL(secret);
    if (url.password.length >= 4) {
      forms.add(url.password);
      forms.add(decodeURIComponent(url.password));
    }
  } catch {
    // is not a URL: it is only worth the whole value
  }
  return [...forms].filter(form => form.length >= 4);
}

/** The message without any secrets; the longer ones first, for a URL do not remain in half. */
export function redactSecrets(text: string, secrets: string[]): string {
  const forms = secrets.flatMap(secretForms).sort((a, b) => b.length - a.length);
  let result = text;
  for (const form of forms) result = result.split(form).join(mask);
  return result;
}
