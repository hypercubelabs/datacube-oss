import {schemas} from '../data/schemas.js';
// Validate independently of row count: LIMIT 0 must not validate unknown expressions.
export function syntheticProjection(name,expression){
 if(!Object.hasOwn(schemas,name)||typeof expression!=='string')return false;
 if(expression==='*'||/^count\(\*\)$/i.test(expression))return true;
 const columns=new Set(schemas[name].columns.map(([column])=>column));
 return expression.split(',').every(value=>/^\w+$/.test(value.trim())&&columns.has(value.trim()));
}
