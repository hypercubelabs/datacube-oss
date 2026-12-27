/** Bounded WKT grammar. Stored shapes must be syntactically complete and polygon rings closed. */
export function validWkt(text:string,crs?:string):boolean{
  if(text.length>100_000)return false;
  const header=/^\s*(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)(?:\s+(ZM|Z|M))?\s*/i.exec(text);
  if(!header)return false;
  const rest=text.slice(header[0].length),tokens=rest.match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[(),]/g)||[];
  if(tokens.length>30_000||tokens.join('')!==rest.replace(/\s+/g,''))return false;
  const dimensions=header[2]?.toUpperCase()==='ZM'?4:header[2]?3:2,geographic=['EPSG:4326','WGS84'].includes(crs||'');let at=0;
  const expect=(token:string)=>{if(tokens[at++]!==token)throw Error();};
  const tuple=()=>{const values:number[]=[];for(let d=0;d<dimensions;d++){const token=tokens[at++];if(!token||['(',')',','].includes(token))throw Error();const number=Number(token);if(!Number.isFinite(number)||Math.abs(number)>1e12||(geographic&&d<2&&Math.abs(number)>(d===0?180:90)))throw Error();values.push(number);}return values;};
  const tuples=()=>{const values=[tuple()];while(tokens[at]===','){at++;values.push(tuple());}return values;};
  const line=(ring=false)=>{expect('(');const points=tuples();expect(')');if(points.length<(ring?4:2))throw Error();if(ring&&points[0]!.some((n,d)=>n!==points.at(-1)![d]))throw Error();};
  const polygon=()=>{expect('(');line(true);while(tokens[at]===','){at++;line(true);}expect(')');};
  try{
    switch(header[1]!.toUpperCase()){
      case 'POINT':expect('(');tuple();expect(')');break;
      case 'LINESTRING':line();break;
      case 'POLYGON':polygon();break;
      case 'MULTILINESTRING':expect('(');line();while(tokens[at]===','){at++;line();}expect(')');break;
      case 'MULTIPOLYGON':expect('(');polygon();while(tokens[at]===','){at++;polygon();}expect(')');break;
      case 'MULTIPOINT':{expect('(');const wrapped=tokens[at]==='(';const point=()=>{if(wrapped)expect('(');tuple();if(wrapped)expect(')');};point();while(tokens[at]===','){at++;point();}expect(')');break;}
      default:return false;
    }
    return at===tokens.length;
  }catch{return false;}
}
