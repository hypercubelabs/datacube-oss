// R4D (VDP): a preparation of Datacube with all operators to prove Export in the reference format (and return by Import).
import type {VisualDocument} from '../../src/visual-prep-model.ts';
const node=(id:string,type:string,name:string,x:number,y:number,config:Record<string,unknown>)=>({id,type,name,position:{x,y},config});
const edge=(source:string,target:string)=>({id:`${source}-${target}`,source,target});
export function datacubePrep():VisualDocument{
 return {nodes:[
  node('s1','source','vendas',40,40,{sample:'workspace.default.vendas'}),
  node('s2','source','Exemplo',40,600,{sample:'local-sample'}),
  node('s3','source','clientes',40,300,{sample:'workspace.default.clientes'}),
  node('f1','filter','Recife',300,40,{column:'cidade',operator:'equals',value:'RECIFE'}),
  node('f2','filter','Muitos',300,170,{column:'qtd',operator:'gt',value:1}),
  node('f3','filter','Web',300,300,{column:'canal',operator:'contains',value:"we'b"}),
  node('f4','filter','Ativos',300,600,{column:'active',operator:'equals',value:true}),
  node('sel','select','Pick',560,40,{columns:['id','cidade']}),
  node('ren','rename','Rename',560,170,{from:'cidade',to:'city'}),
  node('sd','sort','Desc',560,300,{column:'id',direction:'desc'}),
  node('sa','sort','Asc',560,430,{column:'canal',direction:'asc'}),
  node('lim','limit','Top 2',820,300,{count:2}),
  node('agg','aggregate','Soma',820,40,{groupBy:['cidade'],column:'qtd',operation:'sum',as:'total'}),
  node('avg','aggregate','Media',820,600,{groupBy:[],column:'amount',operation:'average',as:'media'}),
  node('cnt','aggregate','Conta',820,170,{groupBy:['cidade'],column:'id',operation:'count',as:'n'}),
  node('j','join','Join',820,430,{joinType:'left',leftKeys:['cliente'],rightKeys:['cliente_id'],matchCase:false}),
  node('cmb','combine','Union',1080,40,{operation:'union',strategy:'all',byName:false,allowMissing:false}),
  node('cbn','combine','By name',1080,170,{operation:'union',strategy:'distinct',byName:true,allowMissing:true}),
  node('code','sql','Code',1080,300,{sql:`SELECT cidade, sum(qtd) AS "Total_q" -- soma "por" cidade\nFROM vendas\nWHERE coalesce(canal, '') <> 'it''s' AND codigo NOT LIKE '%\\%'\nGROUP BY cidade`}),
  node('out','output','Output',1340,300,{destination:'workspace.default.saida'}),
 ],edges:[
  edge('s1','f1'),edge('s1','f2'),edge('s1','f3'),edge('s2','f4'),edge('s1','sel'),edge('s1','ren'),edge('s1','sd'),edge('s1','sa'),edge('sd','lim'),edge('s1','agg'),edge('s2','avg'),edge('s1','cnt'),
  edge('s1','j'),edge('s3','j'),edge('f1','cmb'),edge('f2','cmb'),edge('sel','cbn'),edge('f4','cbn'),edge('s1','code'),edge('code','out'),
 ]};
}
