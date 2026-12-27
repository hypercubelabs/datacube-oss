// Linux volume of the installation; it does not receive paths or job code.
import { chmodSync, chownSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { treeDigestOf } from './profiles.ts';
import { stampProves, treeFingerprintOf, writeStamp } from './runtime-stamps.ts';

// Conference stamps: only this process writes in the volumes of runtime (the other services mount them :ro). After checking
// an entire volume against the approved treeDigest, save the digest in a separate volume; in the next up, the same
// approved digest does not reread GBs of libraries. New approved digest (another version of the adapter) redoes everything.
// Installation without the volume of seals continues checking everything, as before.
const stamps = '/runtime/stamps';
// DAT-171: The seal now ties the approved digest to the folder fingerprint (metadata); see runtime-stamps.ts. Old seal (only the digest) proves nothing:
// the full conference rotates once and rerecorded the seal in new format.
const sealed = (name: string, dir: string, digest: string): boolean => existsSync(stamps) && existsSync(dir) && stampProves(stamps, name, dir, digest);
// Check the entire folder against the approved digest and then record the seal (fingerprint taken before the conference and equal after).
const verifyAndSeal = (name: string, dir: string, digest: string, failure: string): void => {
  const before = existsSync(stamps) ? treeFingerprintOf(dir) : '';
  if (treeDigestOf(dir) !== digest) throw new Error(failure);
  if (before) writeStamp(stamps, name, dir, digest, before);
};
// No valid seal: check the DESTINO before copying or reading the source. Destination already equal to the approved
// digest turns seal and runtime is skipped; any other content follows the usual path (copying and conference, with the same refusals).
const alreadyPrepared = (name: string, dir: string, digest: string): boolean => {
  if (!existsSync(dir) || readdirSync(dir).length === 0) return false;
  const before = existsSync(stamps) ? treeFingerprintOf(dir) : '';
  if (treeDigestOf(dir) !== digest) return false;
  if (before) writeStamp(stamps, name, dir, digest, before);
  console.log(`Runtime ${name} already prepared (treeDigest of the destination equal to the approved); nothing to copy.`);
  return true;
};

const adapter = JSON.parse(readFileSync('/repo/adapters/engines/duckdb/adapter.json', 'utf8'));
const source = '/opt/duckdb-dist', destination = '/runtime/duckdb';
if (!sealed('duckdb', destination, adapter.runtime.libs.treeDigest) && !alreadyPrepared('duckdb', destination, adapter.runtime.libs.treeDigest)) {
  if (treeDigestOf(source) !== adapter.runtime.libs.treeDigest) throw new Error('diverging adaptive image libraries');
  mkdirSync(destination, { recursive: true });
  // Runtime update: only replaces a volume that contains exactly one previous approved version (list reviewed here); any other content is refused.
  const approvedPrevious = new Set(['sha256:e4e98150781955f9e6fa5a819f065555abaaadb6bc19459beee454fe674197fe', 'sha256:2ff30863981c9921ad42493d69aa23e13d2d41c4c29b1bc91f466371e65085ea']);
  const current = readdirSync(destination).length === 0 ? null : treeDigestOf(destination);
  if (current !== null && current !== adapter.runtime.libs.treeDigest && approvedPrevious.has(current)) {
    for (const entry of readdirSync(destination)) rmSync(destination + '/' + entry, { recursive: true, force: true });
    console.log('Bibliotecas DuckDB atualizadas de ' + current + ' para ' + adapter.runtime.libs.treeDigest + '.');
  }
  if (readdirSync(destination).length === 0) cpSync(source, destination, { recursive: true });
  // Do not mix versions or delete existing content silently.
  verifyAndSeal('duckdb', destination, adapter.runtime.libs.treeDigest, 'volume DuckDB divergente; prepare um volume novo para o runtime aprovado');
}
// DAT-110: runtime python-3.12-data (numpy, pandas, pyramid and lock DuckDB with hash), in a volume of its own. Old installation without mounted volume goes on without it.
for (const name of ['duckdb-preview','python-data','python-data-v2','python-ml']) {
  const target=`/runtime/${name}`;
  if (!existsSync(target)) continue;
  const adapter=JSON.parse(readFileSync(`/repo/adapters/engines/${name}/adapter.json`,'utf8'));
  const source=`/opt/${name}-dist`, digest=adapter.runtime.libs.treeDigest;
  if (!sealed(name,target,digest) && !alreadyPrepared(name,target,digest)) {
    if (treeDigestOf(source)!==digest) throw new Error(`${name} libraries of the different image of the adapter`);
    if (readdirSync(target).length===0) cpSync(source,target,{recursive:true});
    verifyAndSeal(name,target,digest,`volume ${name} divergente; prepare um volume novo para o runtime aprovado`);
  }
  console.log(`Runtime ${name} ready; treeDigest checked.`);
}
const workerDigest = treeDigestOf('/repo/workers/python');
if (!existsSync('/runtime/python') || treeDigestOf('/runtime/python') !== workerDigest) cpSync('/repo/workers/python', '/runtime/python', { recursive: true });
if(workerDigest!==treeDigestOf('/runtime/python'))throw new Error('divergent Python volume of image; incomplete runtime update');
console.log('Worker and Linux libraries prepared; digest DuckDB checked.');

// The media is optional: a missing or divergent bundle disables only this profile.
if(existsSync('/runtime/media')){
 try{
  const mediaAdapter=JSON.parse(readFileSync('/repo/adapters/engines/media-extraction/adapter.json','utf8'));
  const mediaSource='/opt/media-dist',mediaTarget='/runtime/media';
  if(!sealed('media',mediaTarget,mediaAdapter.runtime.libs.treeDigest)&&!alreadyPrepared('media',mediaTarget,mediaAdapter.runtime.libs.treeDigest)){
  if(treeDigestOf(mediaSource)!==mediaAdapter.runtime.libs.treeDigest)throw new Error('bundle divergente');
  if(readdirSync(mediaTarget).length===0)cpSync(mediaSource,mediaTarget,{recursive:true});
  verifyAndSeal('media',mediaTarget,mediaAdapter.runtime.libs.treeDigest,'volume divergente');
  }
  console.log('Media runtime prepared; treeDigest checked.');
 }catch{console.warn('Media runtime unavailable; the other engines continue.');}
}

if(existsSync('/runtime/semantic')){
 const semanticAdapter=JSON.parse(readFileSync('/repo/adapters/engines/semantic-embedding/adapter.json','utf8'));
 const semanticSource='/opt/semantic-dist',semanticTarget='/runtime/semantic';
 if(!sealed('semantic',semanticTarget,semanticAdapter.runtime.libs.treeDigest)&&!alreadyPrepared('semantic',semanticTarget,semanticAdapter.runtime.libs.treeDigest)){
 if(treeDigestOf(semanticSource)!==semanticAdapter.runtime.libs.treeDigest)throw new Error('divergent semantic bundle');
 if(readdirSync(semanticTarget).length===0)cpSync(semanticSource,semanticTarget,{recursive:true});
 verifyAndSeal('semantic',semanticTarget,semanticAdapter.runtime.libs.treeDigest,'volume semântico divergente; prepare um volume novo');
 }
 console.log('Semantic runtime prepared; treeDigest checked.');
}

if (existsSync('/runtime/migration')) {
  const adapter = JSON.parse(readFileSync('/repo/adapters/engines/migration-sql/adapter.json', 'utf8'));
  const source = '/opt/migration-dist', target = '/runtime/migration';
  const expected = adapter.runtime.libs.treeDigest;
  if (!sealed('migration', target, expected) && !alreadyPrepared('migration', target, expected)) {
    if (treeDigestOf(source) !== expected) throw new Error('bibliotecas SQLGlot divergentes');
    if (readdirSync(target).length === 0) cpSync(source, target, { recursive: true });
    verifyAndSeal('migration', target, expected, 'volume SQLGlot divergente; prepare um volume novo');
  }
}

if(process.env.DATACUBE_APPS==='on'){
  const adapter=JSON.parse(readFileSync('/repo/adapters/apps/apps-python/adapter.json','utf8'));
  const source='/opt/apps-python-dist',target='/runtime/apps-python',expected=adapter.runtime.libs.treeDigest;
  if(!sealed('apps-python',target,expected)&&!alreadyPrepared('apps-python',target,expected)){
    if(treeDigestOf(source)!==expected)throw new Error('Diverging Apps libraries');
    if(readdirSync(target).length===0)cpSync(source,target,{recursive:true});
    verifyAndSeal('apps-python',target,expected,'volume de Apps divergente; prepare um volume novo');
  }
}

// DAT-78: Connector libraries only when the administrator enables.
if(process.env.DATACUBE_DATABASE_CONNECTORS==='on'){
 const dbAdapter=JSON.parse(readFileSync('/repo/adapters/engines/database-python/adapter.json','utf8'));
 const dbSource=process.env.DATACUBE_DATABASE_LIBS_SOURCE??'/opt/database-dist',dbTarget='/runtime/database';
 mkdirSync(dbTarget,{recursive:true});
 // T6: This runtime also wins seal (before rereading the entire volume with each dispatcher and proxy match).
 if(!sealed('database-v3',dbTarget,dbAdapter.runtime.libs.treeDigest)&&!alreadyPrepared('database-v3',dbTarget,dbAdapter.runtime.libs.treeDigest)){
 if(treeDigestOf(dbSource)!==dbAdapter.runtime.libs.treeDigest)throw new Error('bibliotecas database divergentes');
 if(readdirSync(dbTarget).length===0)cpSync(dbSource,dbTarget,{recursive:true});
 verifyAndSeal('database-v3',dbTarget,dbAdapter.runtime.libs.treeDigest,'volume database divergente');
 }
 if(process.env.DATACUBE_CUSTOM_CONNECTORS==='on'){
  const adapter=JSON.parse(readFileSync('/repo/adapters/engines/custom-python/adapter.json','utf8'));
  const source='/opt/custom-dist',target='/runtime/custom',expected=adapter.runtime.libs.treeDigest;
  mkdirSync(target,{recursive:true});
  if(!sealed('custom-python',target,expected)&&!alreadyPrepared('custom-python',target,expected)){
   if(treeDigestOf(source)!==expected)throw new Error('Diverging Custom Connector libraries');
   if(readdirSync(target).length===0)cpSync(source,target,{recursive:true});
   verifyAndSeal('custom-python',target,expected,'volume Custom Connector divergente');
  }
 }
 // Exclusive volume of socket only; the signed capacity allows each connection.
 mkdirSync('/runtime/database-egress',{recursive:true});
 chownSync('/runtime/database-egress',1000,1000);
 chmodSync('/runtime/database-egress',0o700);
}
