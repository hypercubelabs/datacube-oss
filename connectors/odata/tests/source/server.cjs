// Disposable OData v4 over JayStack MIT; never part of the product runtime.
const fs=require('node:fs');
const express=require('express');
const {Edm,odata,ODataController,ODataServer,ODataResult}=require('odata-v4-server');
const {createFilter}=require('odata-v4-inmemory');
const records='/data/sales.json';
if(!fs.existsSync(records))fs.writeFileSync(records,JSON.stringify([{ID:1,VALUE:'one',AMOUNT:12.34},{ID:2,VALUE:'two',AMOUNT:null},{ID:2,VALUE:'tie',AMOUNT:0.01}]));
class Sale {}
Edm.Int64(Sale.prototype,'ID');Edm.Key(Sale.prototype,'ID');Edm.Required(Sale.prototype,'ID');
Edm.String(Sale.prototype,'VALUE');
Edm.Decimal(Sale.prototype,'AMOUNT');Edm.Precision(12)(Sale.prototype,'AMOUNT');Edm.Scale(2)(Sale.prototype,'AMOUNT');
class SalesController extends ODataController {
  async find(context) {
    let rows=JSON.parse(fs.readFileSync(records,'utf8'));
    const url=new URL(context.url,'http://source'),filter=url.searchParams.get('$filter');
    if(filter)rows=rows.filter(createFilter(filter));
    if(url.searchParams.get('$orderby')==='ID')rows.sort((a,b)=>a.ID-b.ID);
    const skip=Number(url.searchParams.get('$skip')||0),more=rows.length>skip+2;
    const result=await ODataResult.Ok(rows.slice(skip,skip+2));
    if(more){
      url.searchParams.set('$skip',String(skip+2));
      const mode=fs.existsSync('/data/mode')?fs.readFileSync('/data/mode','utf8'):'';
      context.response.setHeader('X-Source-Next',mode==='outside'?'http://169.254.169.254/latest/meta-data/':mode==='loop'?'/odata'+context.url:'/odata/Sales?'+url.searchParams);
    }
    return result;
  }
}
odata.GET(SalesController.prototype,'find');odata.context(SalesController.prototype,'find',0);
class Source extends ODataServer {}
Source.namespace='Local';odata.controller(SalesController,'Sales',Sale)(Source);
const config=JSON.parse(fs.readFileSync('/proof/source.json','utf8'));
const app=express();
app.use((req,res,next)=>{
  const expected='Basic '+Buffer.from(config.username+':'+config.password).toString('base64');
  if(req.headers.authorization!==expected){res.set('WWW-Authenticate','Basic realm="source"');return res.status(401).end();}
  // Forces the proof to obtain a new capacity for each connection without reuse of nonce.
  res.set('Connection','close');next();
});
// The library serializes entities; the font extension adds the next page to the envelope.
app.use((req,res,next)=>{
  if(req.path!=='/odata/Sales')return next();
  const chunks=[],end=res.end.bind(res);
  res.write=chunk=>{chunks.push(Buffer.from(chunk));return true;};
  res.end=chunk=>{
    if(res.writableEnded)return res;
    if(chunk)chunks.push(Buffer.from(chunk));
    let bytes=Buffer.concat(chunks);
    if(res.getHeader('X-Source-Next')){
      const body=JSON.parse(bytes.toString('utf8'));body['@odata.nextLink']=res.getHeader('X-Source-Next');
      res.removeHeader('X-Source-Next');bytes=Buffer.from(JSON.stringify(body));
    }
    res.removeHeader('Content-Length');return end(bytes);
  };
  next();
});
app.use('/odata',Source.create());
app.use((_err,_req,res,next)=>res.headersSent?next():res.status(500).json({error:{code:'source_failed'}}));
app.listen(8080,'0.0.0.0');
