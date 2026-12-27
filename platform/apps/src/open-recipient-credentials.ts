// Internal door: Catalog presents opaque, locked and single-use clay. The credentials belong to Applications.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {record,NO_POLICY} from '@datacube/audit';
import {Refusal} from '@datacube/contracts-ts';
import {consumeOpenRecipientCredentialClaim,consumeOpenRecipientRevocationClaim} from '@datacube/catalog';
import type {OpenRecipientCredentialsPort} from '@datacube/catalog';
import type {IdentityService} from '@datacube/identity';
import {resolveApi} from '../../identity/src/api-tokens.ts';
import {verifyCredential,consumeCredentialRate} from './credentials.ts';

export function openRecipientCredentials(identity:IdentityService):OpenRecipientCredentialsPort{
 return {async issue(session,claim){
  const g=consumeOpenRecipientCredentialClaim(session,claim);
  if(g.purpose!=='open-recipient-profile'||Date.parse(g.expiresAt)<=Date.now()||Date.now()>=g.activationExpiresAt)throw new Refusal(403,'forbidden');
  const id=randomUUID(),secret=randomBytes(32).toString('base64url'),verifier=createHash('sha256').update(secret).digest('hex');
  await session.query(`INSERT INTO aplicacoes.credentials(tenant_id,workspace_id,credential_id,subject_id,subject_kind,name,verifier,expires_at,scopes,issuer_kind,issuer_ref)
   VALUES($1,$2,$3,$4,'service',$5,$6,$7,$8,'open-sharing',$9)`,[session.tenantId,g.workspaceId,id,g.serviceId,'OpenSharing '+g.name,verifier,g.expiresAt,JSON.stringify([{family:'dados',access:'read'}]),g.activationId]);
  // Actual line proof newly recorded. identidade/tokenAccess/auditoria failed rollback of the same external transaction.
  const resolved=await resolveApi(session,{tenantId:session.tenantId,id,secret},{verify:verifyCredential,consume:consumeCredentialRate},identity,{scope:'read',callerKind:'service',allowDelegation:false,secondFactor:'credential'});
  if(resolved.identity.principal.workspaceId!==g.workspaceId||resolved.identity.principal.subjectId!==g.serviceId||resolved.credential.accessMode!=='open-sharing')throw new Refusal(403,'forbidden');
  await record(session,{principal:resolved.identity.principal,operation:'developer.credential.open-sharing.issue',resource:{kind:'api-credential',id},decision:'allowed',policyVersion:NO_POLICY,requestId:g.requestId,payload:{activationId:g.activationId,recipientId:g.recipientId}});
  return {credentialId:id,secret:`dcpat.${Buffer.from(session.tenantId).toString('base64url')}.${id}.${secret}`};
 },async revoke(session,claim){
  const g=consumeOpenRecipientRevocationClaim(session,claim);
  for(const ref of g.credentials){
   const changed=await session.query(`UPDATE aplicacoes.credentials SET revoked_at=coalesce(revoked_at,clock_timestamp()),revision=revision+1
    WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3::uuid AND subject_id=$4 AND subject_kind='service' AND issuer_kind='open-sharing' AND issuer_ref=$5 AND revoked_at IS NULL`,[session.tenantId,g.workspaceId,ref.credentialId,g.serviceId,ref.activationId]);
   if(changed.rowCount)await record(session,{principal:g.actor,operation:'developer.credential.open-sharing.revoke',resource:{kind:'api-credential',id:ref.credentialId},decision:'allowed',policyVersion:NO_POLICY,requestId:g.requestId,payload:{recipientId:g.recipientId,activationId:ref.activationId}});
  }
 }};
}
