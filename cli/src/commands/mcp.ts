import {serveStdio,StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import type {Readable} from 'node:stream';
import type {Command} from '../types.ts';
import {UsageError} from '../output.ts';
import {createDatacubeMcp} from '../mcp.ts';
import {mcpStrings as text} from '../mcp-strings.ts';

export const mcpCommand:Command={path:['mcp'],summary:text.summary,minArgs:0,maxArgs:0,async run(ctx){
 if(!ctx.io.stdoutStream)throw new UsageError(text.stream);
 const config=ctx.client().config.assertComplete();
 const input=ctx.io.stdin as Readable;
 let finish!:()=>void;
 const closed=new Promise<void>(resolve=>{finish=resolve;});
 const transport=new StdioServerTransport(input,ctx.io.stdoutStream,{maxBufferSize:1024**2});
 input.once('end',finish);input.once('close',finish);
 const handle=serveStdio(()=>createDatacubeMcp(config),{transport,onerror:()=>{ctx.out.stderr(`${text.transport}\n`);finish();}});
 try{if(!input.readableEnded&&!input.destroyed)await closed;}
 finally{input.removeListener('end',finish);input.removeListener('close',finish);await handle.close();}
}};
