// Saves file with secret only to the owner: 0600 in Unix; on Windows, ACL without inheritance and access only to the current user.
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { userInfo } from 'node:os';

function windowsUser(): string {
  const domain = process.env.USERDOMAIN;
  const name = process.env.USERNAME;
  return domain && name ? `${domain}\\${name}` : userInfo().username;
}

export function writeSecretFile(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  if (process.platform === 'win32') {
    // Creates empty, locks ACL and then saves the contents.
    if (!existsSync(file)) closeSync(openSync(file, 'w'));
    execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${windowsUser()}:(F)`], { stdio: 'ignore', windowsHide: true });
    writeFileSync(file, content);
    return;
  }
  writeFileSync(file, content, { mode: 0o600 });
  chmodSync(file, 0o600);
}
