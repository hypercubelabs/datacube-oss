// Read only public ClientHello without finishing TLS or saving the rest of the session.
// It prevents you from using a shared IP of the host accepted with SNI from another host (or speaking pure TCP on 443).
export function clientHelloHost(input: Buffer): string | null {
  if (input.length > 32_768) throw new Error('tls_hello');
  const pieces: Buffer[] = [];
  let offset = 0;
  while (offset + 5 <= input.length) {
    if (input[offset] !== 22 || input[offset + 1] !== 3) throw new Error('tls_hello');
    const size = input.readUInt16BE(offset + 3);
    if (size === 0 || size > 16_384) throw new Error('tls_hello');
    if (offset + 5 + size > input.length) return null;
    pieces.push(input.subarray(offset + 5, offset + 5 + size));
    offset += 5 + size;
    const hello = Buffer.concat(pieces);
    if (hello.length < 4) continue;
    if (hello[0] !== 1) throw new Error('tls_hello');
    const end = 4 + hello.readUIntBE(1, 3);
    if (end > 32_768) throw new Error('tls_hello');
    if (hello.length < end) continue;
    let at = 4 + 2 + 32;
    const skip = (size: number): void => { at += size; if (at > end) throw new Error('tls_hello'); };
    const byte = (): number => { if (at >= end) throw new Error('tls_hello'); return hello[at++]!; };
    const word = (): number => { if (at + 2 > end) throw new Error('tls_hello'); const n = hello.readUInt16BE(at); at += 2; return n; };
    skip(byte()); // session id
    skip(word()); // cipher suites
    skip(byte()); // compression methods
    const extensionsEnd = at + 2 + word();
    if (extensionsEnd !== end) throw new Error('tls_hello');
    let hostname: string | undefined;
    while (at < end) {
      const type = word();
      const length = word();
      // Encrypted ClientHello would hide another destination behind the accepted external SNI. The installation does not use it.
      if (type === 0xfe0d) throw new Error('tls_hello');
      const next = at + length;
      if (next > end) throw new Error('tls_hello');
      if (type === 0) {
        if (hostname !== undefined || at + 2 + word() !== next) throw new Error('tls_hello');
        if (byte() !== 0) throw new Error('tls_hello');
        const nameLength = word();
        if (at + nameLength !== next) throw new Error('tls_hello');
        hostname = hello.subarray(at, next).toString('latin1').toLowerCase();
        if (!/^[a-z0-9.-]+$/.test(hostname)) throw new Error('tls_hello');
      }
      at = next;
    }
    if (!hostname) throw new Error('tls_hello');
    return hostname;
  }
  return null;
}
