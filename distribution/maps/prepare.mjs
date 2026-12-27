// Small versioned artifact: build/atualiza installation does not require internet.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const manifest=JSON.parse(fs.readFileSync(new URL('./world.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
export async function prepareMap(outputDirectory,localFile=fileURLToPath(new URL('./world.pmtiles',import.meta.url))){
  const hash=createHash('sha256');for await(const block of fs.createReadStream(localFile))hash.update(block);
  if(fs.statSync(localFile).size!==manifest.bytes||hash.digest('hex')!==manifest.sha256)throw Error('Light world differs from DAT-129 manifesto');
  fs.mkdirSync(outputDirectory,{recursive:true});const output=path.join(outputDirectory,'world.pmtiles');
  if(path.resolve(localFile)!==path.resolve(output))fs.copyFileSync(localFile,output);
  fs.copyFileSync(fileURLToPath(new URL('./world.json',import.meta.url)),path.join(outputDirectory,'world.json'));return output;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(await prepareMap(path.resolve(process.argv[2]??'maps'),process.argv[3]?path.resolve(process.argv[3]):undefined));
