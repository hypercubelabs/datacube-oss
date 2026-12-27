// Deploy from a Git repository (CMP-06). The font turns the same unchanging snapshot from the Workspace folder (files + digest): the repository is read
// once, in the deploy, and then there is only the source reference (URL without credentials and the commit in which the reference was resolved).
// The network is that of Git folders: only https, port 443, operator list host, always by the output gateway (DNS and public address decided there),
// without redirecting, shallow clone of a commit, with byte limits, objects, files, depth and time. The token comes from the vault.
// (Settings › Linked accounts, QUEM credentials deploys), only in the connection header, and no error text from here loads it.
import {Refusal} from '@datacube/contracts-ts';
import type {HostedAppDeploymentRequest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {gitRefusal} from '../git/folders.ts';
import {commitOf} from '../git/job-checkout.ts';
import {fetchSnapshot,GitRemoteError,limitsOf,listRefs,remoteUrl} from '../git/transport.ts';
import type {GitAuth,GitNetwork,Snapshot} from '../git/transport.ts';
import type {SourceFile} from './source.ts';
import {workspaceSourceLimits} from './workspace-source.ts';

export interface GitSourcePort{
 network:GitNetwork|null;
 /** Before any connection: Workspace URL list (refuses 403) and, opened in the vault for this operation only, QUEM Git credentials deploy (the provider's standard); no credential or closed safe: null (public repository). */
 authorize(s:TenantSession,i:ResolvedIdentity,url:URL,provider:string,ctx:{requestId:string}):Promise<(GitAuth&{credentialId:string})|null>;
}
export type GitRequest=NonNullable<HostedAppDeploymentRequest['git']>;
export interface GitOrigin{url:string;provider:GitRequest['provider'];ref:GitRequest['ref'];commit:string;path:string|null}
export interface GitSnapshot{origin:GitOrigin;files:SourceFile[];credentialId:string|null}
// Deploy limits, below the Git folders: the app only loads small code.
export const gitSourceLimits={responseBytes:16*1024*1024,objects:5000,objectBytes:4*1024*1024,totalBytes:32*1024*1024,timeoutMs:30_000} as const;
const segment=/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const LFS=Buffer.from('version https://git-lfs.github.com/spec/v1');
const refuse=(_why='generic',message?:string)=>new Refusal(422,'capability_unsupported',[{field:'git',reason:'unsupported'}],message?{message}:undefined);

/** Commit files under `path` as SourceFile. Symbolic link, submodule and LFS pointer refuse the entire deploy; point names (.git*, .env) stay out. */
export function appFilesOf(snap:Pick<Snapshot,'files'>,path:string|null):SourceFile[]{
 const prefix=path?path.replace(/\/+$/,'')+'/':'';
 const files:SourceFile[]=[];let bytes=0;
 for(const [name,entry] of [...snap.files.entries()].sort((a,b)=>Buffer.compare(Buffer.from(a[0]),Buffer.from(b[0])))){
  if(prefix&&!name.startsWith(prefix))continue;
  const relative=name.slice(prefix.length),parts=relative.split('/');
  // Even within a metadata folder the link or submodule is refused before ignoring: nothing ambiguous in what the deploy takes.
  if(entry.mode==='120000')throw refuse('symlink','The repository has a symbolic link, which is not followed, so nothing was deployed.');
  if(entry.mode==='160000')throw refuse('submodule','The repository has a submodule, which is not fetched, so nothing was deployed.');
  if(parts.some(part=>part.startsWith('.')))continue;
  if(entry.mode!=='100644'&&entry.mode!=='100755'||!entry.content)throw refuse();
  if(entry.content.subarray(0,LFS.length).equals(LFS))throw refuse('lfs','The repository stores this file with Git LFS, which is not fetched, so nothing was deployed.');
  if(parts.length>8||relative.length>200||!parts.every(part=>segment.test(part)&&part!=='..'))throw refuse();
  if(files.length>=workspaceSourceLimits.files)throw new Refusal(422,'quota_exceeded');
  bytes+=entry.content.length;
  if(bytes>workspaceSourceLimits.bytes)throw new Refusal(422,'quota_exceeded');
  files.push({path:relative,content:entry.content.toString('base64')});
 }
 if(!files.length)throw refuse();
 return files;
}

export async function gitSnapshot(port:GitSourcePort,s:TenantSession,i:ResolvedIdentity,input:GitRequest,ctx:{requestId:string}):Promise<GitSnapshot>{
 const base=port.network;
 if(!base)return gitRefusal(new GitRemoteError('disabled'),false);
 const network:GitNetwork={...base,timeoutMs:Math.min(base.timeoutMs??gitSourceLimits.timeoutMs,gitSourceLimits.timeoutMs),
  limits:{...base.limits,maxResponseBytes:Math.min(limitsOf(base).maxResponseBytes,gitSourceLimits.responseBytes),maxObjects:Math.min(limitsOf(base).maxObjects,gitSourceLimits.objects),maxObjectBytes:Math.min(limitsOf(base).maxObjectBytes,gitSourceLimits.objectBytes),maxTotalBytes:Math.min(limitsOf(base).maxTotalBytes,gitSourceLimits.totalBytes)}};
 let url:URL;
 try{url=remoteUrl(input.url,network.hosts);}catch(e){return gitRefusal(e,false);}
 const auth=await port.authorize(s,i,url,input.provider,ctx);
 let snap:Snapshot;
 try{
  const refs=await listRefs(network,url,auth);
  snap=await fetchSnapshot(network,url,auth,refs,commitOf(refs,input.ref));
 }catch(e){return gitRefusal(e,Boolean(auth));}
 const files=appFilesOf(snap,input.path??null);
 return {origin:{url:url.origin+url.pathname,provider:input.provider,ref:input.ref,commit:snap.commitSha,path:input.path??null},files,credentialId:auth?.credentialId??null};
}
