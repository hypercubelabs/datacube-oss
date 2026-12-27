// Download the llama.cpp runtime and the weights of the local test model, exactly those of runtime-lock.json (F0 proof copy, DAT-22): gives
// size and SHA-256 of each download (different file is deleted and script fails), You pull the runtime and find `llama-server`, just for the runner.
// Use: node baixar.mjs <pasta> (writes LLAMA_SERVER and LLAMA_MODEL in GITHUB_ENV, if any, and prints paths)
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, createWriteStream, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const lock = JSON.parse(readFileSync(new URL('../runtime-lock.json', import.meta.url), 'utf8'));

export async function baixar(item, destino) {
  const url = new URL(item.url);
  if (url.protocol !== 'https:') throw new Error('download_sem_https');
  const resposta = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(900_000) });
  if (!resposta.ok || !resposta.body) throw new Error('download_falhou');
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    await pipeline(Readable.fromWeb(resposta.body), async function* (fonte) {
      for await (const parte of fonte) {
        bytes += parte.length;
        if (bytes > item.bytes) throw new Error('download_maior_que_o_pinado');
        hash.update(parte);
        yield parte;
      }
    }, createWriteStream(destino));
    if (bytes !== item.bytes || hash.digest('hex') !== item.sha256) throw new Error('download_integridade');
  } catch (erro) {
    rmSync(destino, { force: true });
    throw erro;
  }
}

/** Exactly a regular file called llama-server inside the extracted folder. */
export function acharServidor(pasta) {
  const achados = readdirSync(pasta, { recursive: true }).map(nome => join(pasta, String(nome))).filter(caminho => caminho.split(/[\\/]/).at(-1) === 'llama-server' && statSync(caminho).isFile());
  if (achados.length !== 1) throw new Error('servidor_nao_encontrado');
  chmodSync(achados[0], 0o755);
  return achados[0];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pasta = resolve(process.argv[2] ?? '.local/llama');
  rmSync(pasta, { recursive: true, force: true });
  mkdirSync(join(pasta, 'runtime'), { recursive: true });
  await baixar(lock.localRuntime, join(pasta, 'runtime.tar.gz'));
  const extrair = spawnSync('tar', ['-xzf', join(pasta, 'runtime.tar.gz'), '-C', join(pasta, 'runtime')], { stdio: 'inherit' });
  if (extrair.status !== 0) throw new Error('extracao_falhou');
  const servidor = acharServidor(join(pasta, 'runtime'));
  // The weights are only lowered after the runtime has been checked and found.
  const modelo = join(pasta, 'model.gguf');
  await baixar(lock.localModel, modelo);
  console.log(JSON.stringify({ servidor: dirname(servidor).replace(pasta, '.'), modeloBytes: lock.localModel.bytes, runtime: lock.localRuntime.release }));
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `LLAMA_SERVER=${servidor}\nLLAMA_MODEL=${modelo}\n`);
}
