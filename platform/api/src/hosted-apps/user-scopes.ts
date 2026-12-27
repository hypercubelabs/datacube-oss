// User-name authorization (OBO) of Apps: the FECHADA scope list and the only routes each releases.
// A OBO token never goes past a route from here, even if the person can do much more; and within it the person remains under normal authorization.
// Minimal purpose scopes: only catalog reading, reading of volume files and execution of SQL. No record file, no administrating, no issuing credentials, no
// touching of Apps themselves (the /v1/hosted-apps route is not in any scope, so the App can't give itself more scope or consent for itself).
export const userAuthorizationScopes=['sql','catalog.read','files.read'] as const;
export type UserAuthorizationScope=typeof userAuthorizationScopes[number];
export const userAuthorizationRoutes:Readonly<Record<UserAuthorizationScope,readonly string[]>>={
 sql:['POST /v1/queries','POST /v1/compute-pools/{id}/sql','GET /v1/runs/{id}'],
 'catalog.read':['GET /v1/catalogs','GET /v1/catalogs/{catalog}','GET /v1/catalogs/{catalog}/schemas','GET /v1/catalogs/{catalog}/schemas/{schema}','GET /v1/catalogs/{catalog}/schemas/{schema}/tables','GET /v1/tables/{catalog}/{schema}/{table}','GET /v1/tables/{catalog}/{schema}/{table}/sample'],
 'files.read':['GET /v1/catalogs/{catalog}/schemas/{schema}/volumes','GET /v1/volumes/{id}','GET /v1/volumes/{id}/entries','GET /v1/volumes/{id}/files'],
};
export const isUserAuthorizationScope=(value:unknown):value is UserAuthorizationScope=>typeof value==='string'&&(userAuthorizationScopes as readonly string[]).includes(value);
/** Standardized list (without repetition, in fixed order) or null if there is something outside the closed list. */
export function normalizeUserScopes(value:unknown):UserAuthorizationScope[]|null{
 if(!Array.isArray(value)||value.length>userAuthorizationScopes.length||!value.every(isUserAuthorizationScope))return null;
 const set=new Set<string>(value);
 return userAuthorizationScopes.filter(scope=>set.has(scope));
}
export function userScopeAllowsRoute(scopes:readonly string[],method:string,template:string):boolean{
 const key=(method==='HEAD'?'GET':method)+' '+template;
 return userAuthorizationScopes.some(scope=>scopes.includes(scope)&&userAuthorizationRoutes[scope].includes(key));
}
