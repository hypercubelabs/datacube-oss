// Applications that log in to this installation (Dex customers using people). A list only: the Dex configuration
// mounts customers here and GET /v1/installation returns it to Account Console › App connections.
export const signInApps = [{ clientId: 'datacube-web', name: 'Datacube' }, { clientId: 'datacube-cli', name: 'Datacube CLI' }] as const;
