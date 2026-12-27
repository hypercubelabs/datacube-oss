// User-name authorization (OBO) of Apps: consent per person and App, short token attached to the App and scopes, and token VIVA verification.
// The token has the dcpat format (the same bearer of API credentials), but lives in its own table and only goes for 5 minutes. With each call the API checks
// again: the OBO of the App is turned on, the scope is still declared, the person still consented and is still active member. So revoke, shut down or remove cuts on time.
// The authorization of the person (politics, RLS, columns) continues to be valid within the route; the scope only limits QUAIS routes the App reaches on its behalf.
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import type {TenantSession} from '@datacube/db';
import type {ApiCredential,ApiProof} from '../../../identity/src/api-tokens.ts';
import {normalizeUserScopes} from './user-scopes.ts';
import type {UserAuthorizationScope} from './user-scopes.ts';

export const userTokenLifetimeMs=5*60_000;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
interface TokenRow{token_id:string;workspace_id:string;app_id:string;subject_id:string;verifier:string;scopes:string[];created_at:Date;expires_at:Date;obo_enabled:boolean;obo_scopes:string[];consent_scopes:string[]|null;active:boolean}

/** Live check of a OBO token. Any failure is null (the API responds 401 without telling why). */
export async function verifyAppUserToken(s:TenantSession,proof:ApiProof):Promise<ApiCredential|null>{
 const row=(await s.query<TokenRow>(
  `SELECT t.token_id,t.workspace_id,t.app_id,t.subject_id,t.verifier,t.scopes,t.created_at,t.expires_at,a.obo_enabled,a.obo_scopes,c.scopes AS consent_scopes,
     EXISTS(SELECT 1 FROM fundacao.memberships m WHERE m.tenant_id=t.tenant_id AND m.workspace_id=t.workspace_id AND m.subject_id=t.subject_id AND m.state='active') AS active
   FROM aplicacoes.hosted_app_user_tokens t
   JOIN aplicacoes.hosted_apps a ON a.tenant_id=t.tenant_id AND a.workspace_id=t.workspace_id AND a.app_id=t.app_id
   LEFT JOIN aplicacoes.hosted_app_user_consents c ON c.tenant_id=t.tenant_id AND c.workspace_id=t.workspace_id AND c.app_id=t.app_id AND c.subject_id=t.subject_id
   WHERE t.tenant_id=$1 AND t.token_id=$2 AND t.expires_at>clock_timestamp()`,[s.tenantId,proof.id])).rows[0];
 const supplied=Buffer.from(hash(proof.secret),'hex'),expected=Buffer.from(row?.verifier??'0'.repeat(64),'hex');
 if(!timingSafeEqual(supplied,expected)||!row||s.tenantId!==proof.tenantId)return null;
 // Effective scope = token . . . which the App still states . . what the person still accepts. Connected, consented and member, or nothing.
 if(!row.obo_enabled||!row.active||!row.consent_scopes)return null;
 const effective=row.scopes.filter(scope=>row.obo_scopes.includes(scope)&&row.consent_scopes!.includes(scope));
 if(!effective.length)return null;
 return {id:row.token_id,workspaceId:row.workspace_id,subjectId:row.subject_id,subjectKind:'human',scopes:[],issuedAt:row.created_at.getTime()/1000,expiresAt:row.expires_at.getTime()/1000,accessMode:'app-user',issuerRef:row.app_id,userScopes:effective};
}
/** Same quota of credentials (120 per minute); false = nonexistent token or token. */
export async function consumeAppUserTokenRate(s:TenantSession,id:string):Promise<boolean>{
 const row=(await s.query<{rate_count:number}>(`UPDATE aplicacoes.hosted_app_user_tokens SET rate_count=CASE WHEN rate_window=floor(extract(epoch FROM clock_timestamp())/60)::bigint THEN least(rate_count+1,121) ELSE 1 END,rate_window=floor(extract(epoch FROM clock_timestamp())/60)::bigint WHERE tenant_id=$1 AND token_id=$2 RETURNING rate_count`,[s.tenantId,id])).rows[0];
 return !!row&&row.rate_count<=120;
}
export interface AppUserTokenTarget{workspaceId:string;appId:string;subjectId:string}
/**
 * * Emit the short token for the person using the App. Only with OBO on, consent covering all declared scopes and the active member person; otherwise null
 * (the App opens normally without token). The returned value exists only here and in the App header: the checker (hash) is in the database.
 */
export async function issueAppUserToken(s:TenantSession,target:AppUserTokenTarget,sessionExpiresAt:number,now=Date.now()):Promise<{token:string;expiresAt:number;scopes:UserAuthorizationScope[]}|null>{
 const app=(await s.query<{obo_enabled:boolean;obo_scopes:string[];consent_scopes:string[]|null;active:boolean}>(
  `SELECT a.obo_enabled,a.obo_scopes,c.scopes AS consent_scopes,
     EXISTS(SELECT 1 FROM fundacao.memberships m WHERE m.tenant_id=a.tenant_id AND m.workspace_id=a.workspace_id AND m.subject_id=$4 AND m.state='active') AS active
   FROM aplicacoes.hosted_apps a LEFT JOIN aplicacoes.hosted_app_user_consents c ON c.tenant_id=a.tenant_id AND c.workspace_id=a.workspace_id AND c.app_id=a.app_id AND c.subject_id=$4
   WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.app_id=$3`,[s.tenantId,target.workspaceId,target.appId,target.subjectId])).rows[0];
 if(!app||!app.obo_enabled||!app.active||!app.consent_scopes)return null;
 const declared=normalizeUserScopes(app.obo_scopes);
 if(!declared?.length||!declared.every(scope=>app.consent_scopes!.includes(scope)))return null;
 const expiresAt=Math.min(now+userTokenLifetimeMs,sessionExpiresAt);
 if(!Number.isFinite(expiresAt)||expiresAt<=now+5_000)return null;
 const id=randomUUID(),secret=randomBytes(32).toString('base64url');
 // Cleaning up what you've already won for this person and this App: the table doesn't grow with use.
 await s.query(`DELETE FROM aplicacoes.hosted_app_user_tokens WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND subject_id=$4 AND expires_at<clock_timestamp()-interval '1 hour'`,[s.tenantId,target.workspaceId,target.appId,target.subjectId]);
 await s.query(`INSERT INTO aplicacoes.hosted_app_user_tokens(tenant_id,workspace_id,app_id,token_id,subject_id,verifier,scopes,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),clock_timestamp()+($8::text||' milliseconds')::interval)`,
  [s.tenantId,target.workspaceId,target.appId,id,target.subjectId,hash(secret),declared,String(expiresAt-now)]);
 return {token:`dcpat.${Buffer.from(s.tenantId).toString('base64url')}.${id}.${secret}`,expiresAt,scopes:declared};
}
