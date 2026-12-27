import type {SecretsService} from './service.ts';

/** Workspace scope port. Catalog authorizes scope before opening by App. */
export function workspaceSecretVault(secrets:SecretsService){
 return {
  get isOpen(){return secrets.isOpen;},
  put:secrets.putWorkspaceSecret,
  revoke:secrets.revokeWorkspaceSecret,
  lookupForApp:secrets.lookupWorkspaceSecret,
  openForApp:secrets.openWorkspaceSecret,
 };
}
