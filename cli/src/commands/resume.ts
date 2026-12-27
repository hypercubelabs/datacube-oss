import {collect} from '@datacube/sdk';
import type {Command} from '../types.ts';
import {printList} from '../output.ts';
import {resumeStrings} from '../interactive/resume-strings.ts';
import {run} from '../main.ts';
export const resumeCommand:Command={path:['resume'],summary:resumeStrings.summary,maxArgs:0,async run(ctx){
 if(ctx.io.isTTY&&ctx.globals.output==='text'){
  const {startInteractive}=await import('../interactive/index.ts');
  await startInteractive(ctx.io.env,run,ctx.registry,{profile:ctx.globals.profile,resume:true});return;
 }
 const rows=await collect(ctx.client().tessAgents.recentConversations({limit:20,maxItems:20}));
 printList(ctx,rows,[{header:'Conversation',get:x=>x.id},{header:'Agent',get:x=>x.agentName},{header:'Title',get:x=>x.title},{header:'Updated',get:x=>x.updatedAt}]);
}};
