import { WorkspaceClient,collect } from '@datacube/sdk';
import type { Command } from '../types.ts';
import { UsageError,printJson,str } from '../output.ts';
import { CLI_USER_AGENT } from '../version.ts';
import { tessExecStrings as text } from '../tess-strings.ts';
import { checkProposals, proposalRefs, proposalStrings } from '../proposals.ts';

export const tessExecCommand:Command={
 path:['tess','exec'],summary:text.summary,usage:text.usage,minArgs:1,maxArgs:1,
 options:{agent:{type:'string',description:text.agentOption}},
 async run(ctx){
  const prompt=ctx.args[0]!;
  if(!prompt.trim()||prompt.length>16000)throw new UsageError(text.empty);
  const configured=ctx.client();
  // No creation/message retractions: uncertain result failure requires inspection, never another automatic question.
  const w=new WorkspaceClient({host:configured.config.host,token:configured.config.token,env:{},userAgentSuffix:CLI_USER_AGENT,retry:{maxRetries:0},requestTimeoutMs:5*60_000});
  const chosen=str(ctx.flags.agent);
  let agent;
  if(chosen)agent=await w.tessAgents.get(chosen);
  else{
   const agents=await collect(w.tessAgents.list({limit:2,maxItems:2}));
   if(!agents.length)throw new UsageError(text.noAgent);
   if(agents.length>1)throw new UsageError(text.ambiguous);
   agent=agents[0]!;
  }
  const conversation=await w.tessAgents.createConversation(agent.ref.id,'CLI · Tess exec');
  const message=await w.tessAgents.sendMessage(agent.ref.id,conversation.id,prompt);
  // Proposal cited by Tess: reread with the current identity and shown with the link of the approval screen; never approved here.
  const refs=proposalRefs(message),proposals=refs.length?await checkProposals(w,refs):[];
  if(ctx.globals.output==='json')printJson(ctx,{agentId:agent.ref.id,conversationId:conversation.id,message,...(proposals.length?{proposals}:{})});
  else ctx.out.stdout(`${message.answer}\n${proposals.map(v=>`\n${proposalStrings.execLine(v)}\n`).join('')}`);
 },
};
