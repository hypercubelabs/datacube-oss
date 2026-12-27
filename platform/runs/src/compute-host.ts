import pg from 'pg';
/** Single owner per stable host; disconnection revokes local dispatch. */
export async function acquireComputeHost(connectionString:string,host:string,onLost:()=>void){
 const client=new pg.Client({connectionString,connectionTimeoutMillis:5000,keepAlive:true});await client.connect();
 const result=await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,98101)) locked',[host]);
 if(result.rows[0]?.locked!==true){await client.end();throw new Error('compute_host_owned');}
 client.on('error',onLost);client.on('end',onLost);
 return {close:async()=>{client.removeAllListeners('error');client.removeAllListeners('end');await client.end();}};
}
export function createComputeProcessScanner(connectionString:string){
 const pool=new pg.Pool({connectionString,max:1,connectionTimeoutMillis:5000,statement_timeout:5000});
 pool.on('error',()=>{});
 return {query:()=>pool.query<{tenant_id:string}>('SELECT tenant_id FROM fundacao.compute_process_tenants()'),close:()=>pool.end()};
}
