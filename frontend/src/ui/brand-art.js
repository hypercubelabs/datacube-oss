// Home isometric illustrations in the Datacube mark (MARCA.md §6): a single floor, line of 1 px, faces in two ashes,
// and only one lit element, ACT. RAW = loose points, MODEL = connected objects, ACT = the cube with the top lit.
const C30=Math.cos(Math.PI/6),U=7;
const P=(x,y,z)=>[100+(x-z)*C30*U,40+(x+z)*.5*U-y*U];
const pts=a=>a.map(p=>p.map(v=>v.toFixed(1)).join(',')).join(' ');
const line='stroke="var(--text)" stroke-width="1" stroke-linejoin="round" vector-effect="non-scaling-stroke"';
const floor=()=>`<polygon points="${pts([P(-5,0,-5),P(5,0,-5),P(5,0,5),P(-5,0,5)])}" fill="var(--surface-2)" stroke="var(--border)" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
function cube(x,z,s,h,top='var(--surface-2)'){
  const T=[P(x,h,z),P(x+s,h,z),P(x+s,h,z+s),P(x,h,z+s)],B=[P(x,0,z),P(x+s,0,z),P(x+s,0,z+s),P(x,0,z+s)];
  return `<polygon points="${pts([T[3],T[2],B[2],B[3]])}" fill="var(--surface-3)" ${line}/><polygon points="${pts([T[1],T[2],B[2],B[1]])}" fill="var(--bg)" ${line}/><polygon points="${pts(T)}" fill="${top}" ${line}/>`;
}
const svg=body=>`<svg class="dc-iso" viewBox="0 0 200 80" aria-hidden="true" focusable="false">${body}</svg>`;
const raw=floor()+[[-4,-3],[-2,-4],[1,-4],[3,-2],[-3,0],[0,-1],[2,1],[-4,3],[-1,2],[1,4],[4,3],[3,-4.5],[-2,4.2]].map(([x,z])=>{const [cx,cy]=P(x,0,z);return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="1.8" fill="var(--text)"/>`;}).join('');
const objs=[[-4,-3],[1.5,-3.5],[-1,1.5]];
const model=floor()+[[0,1],[0,2],[1,2]].map(([a,b])=>{const [x1,y1]=P(objs[a][0]+1,0,objs[a][1]+1),[x2,y2]=P(objs[b][0]+1,0,objs[b][1]+1);return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" ${line}/>`;}).join('')+objs.slice().sort((a,b)=>a[0]+a[1]-b[0]-b[1]).map(([x,z])=>cube(x,z,2,2)).join('');
const act=floor()+cube(-4,-3,1.6,1.6)+cube(2.4,-3.6,1.6,1.6)+cube(-1.5,.2,3,3,'var(--brand-signal)');
export const brandArt={raw:svg(raw),model:svg(model),act:svg(act)};
