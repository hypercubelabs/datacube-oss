// DAT-11: base map of the operational Map, drawn by us (vector, no tiles, no network). Contours are hand-simplified from public geographical facts
// (coast and border turning points round to a tenth of a degree), so there is no third-party dataset and no license to carry (CC0 / public domain).
// Coordinates are [longitude, latitude]. The map is an equirectangular projection fitted to Brazil.
export const GEO_LICENSE='Hand-drawn simplified contours (CC0). No tiles, no external service.';

/** Brazil (clockwise from Oiapoque). */
export const BRAZIL=[
 [-51.6,4.2],[-50.0,1.8],[-50.3,0.1],[-48.5,-0.3],[-46.0,-1.0],[-44.5,-2.5],[-41.8,-2.9],[-39.0,-3.0],[-37.0,-4.8],[-35.2,-5.3],[-34.8,-7.1],[-34.9,-8.1],[-35.5,-9.4],
 [-37.0,-11.0],[-38.5,-13.0],[-39.0,-15.0],[-39.2,-17.7],[-39.7,-19.5],[-40.3,-20.3],[-41.0,-22.0],[-42.0,-22.9],[-43.2,-23.0],[-44.7,-23.4],[-46.3,-23.9],[-48.0,-25.0],
 [-48.6,-26.5],[-48.6,-28.0],[-49.7,-29.3],[-50.9,-31.0],[-52.2,-32.2],[-53.4,-33.7],[-53.2,-32.9],[-54.5,-31.6],[-55.6,-30.9],[-57.6,-30.2],[-57.2,-29.4],[-56.0,-28.2],
 [-54.5,-27.3],[-53.8,-26.3],[-54.6,-25.6],[-54.3,-24.0],[-55.4,-23.9],[-55.6,-22.2],[-57.9,-22.1],[-57.9,-20.9],[-58.2,-20.1],[-57.9,-17.6],[-58.4,-16.3],[-60.2,-16.2],
 [-60.0,-14.5],[-61.5,-13.5],[-63.0,-12.6],[-65.3,-10.4],[-68.7,-11.0],[-70.6,-11.0],[-72.5,-9.5],[-73.8,-7.3],[-72.8,-5.0],[-70.0,-4.2],[-69.4,-1.1],[-69.8,1.1],[-67.3,2.1],
 [-66.9,1.2],[-65.5,0.8],[-64.0,1.9],[-64.0,3.7],[-62.8,4.0],[-60.7,5.2],[-60.0,4.5],[-59.8,2.7],[-58.0,1.5],[-56.5,1.9],[-54.0,2.3],[-52.0,4.2]
];
/** The whole continent, coarse, drawn under Brazil so the neighbors show as land. */
export const SOUTH_AMERICA=[
 [-71.5,11.5],[-68.0,10.7],[-64.0,10.6],[-61.5,10.5],[-60.0,8.5],[-57.5,6.0],[-55.0,5.8],[-52.0,4.8],[-50.0,1.5],[-48.5,-0.5],[-44.5,-2.5],[-39.0,-3.0],[-35.2,-5.3],
 [-34.9,-8.1],[-37.0,-11.0],[-38.5,-13.0],[-39.2,-17.7],[-41.0,-22.0],[-43.2,-23.0],[-46.3,-23.9],[-48.6,-26.5],[-48.6,-28.0],[-50.9,-31.0],[-53.4,-33.7],[-54.9,-34.9],
 [-58.4,-34.6],[-57.0,-36.5],[-57.5,-38.2],[-62.0,-39.0],[-62.3,-40.6],[-65.0,-41.0],[-65.2,-43.5],[-67.5,-46.0],[-68.0,-50.0],[-70.0,-50.0],[-72.0,-45.0],[-73.5,-37.0],
 [-71.6,-30.0],[-70.3,-18.5],[-76.0,-14.0],[-81.2,-6.0],[-80.0,-2.0],[-79.0,1.5],[-77.5,4.0],[-77.4,8.5],[-75.5,10.6],[-73.0,11.3]
];
/** Reference cities (name, lon, lat, rank). Rank 1 labels show at every zoom, rank 2 when zoomed in. */
export const REF_CITIES=[
 ['Brasília',-47.93,-15.78,1],['Manaus',-60.02,-3.12,1],['Belém',-48.5,-1.45,2],['Cuiabá',-56.1,-15.6,2],['Fortaleza',-38.54,-3.73,2],['Goiânia',-49.25,-16.68,2],
 ['Belo Horizonte',-43.94,-19.92,2],['Campinas',-47.06,-22.91,3],['Florianópolis',-48.55,-27.6,3]
];
/** City coordinates used by the simulated Lumina Distribution objects. */
export const CITY={
 'São Paulo':[-46.63,-23.55],'Rio de Janeiro':[-43.17,-22.91],'Curitiba':[-49.27,-25.43],'Porto Alegre':[-51.23,-30.03],'Salvador':[-38.5,-12.97],'Recife':[-34.88,-8.05],
 'Belo Horizonte':[-43.94,-19.92],'Campinas':[-47.06,-22.91],'Fortaleza':[-38.54,-3.73],'Brasília':[-47.93,-15.78],'Goiânia':[-49.25,-16.68],'Manaus':[-60.02,-3.12]
};
/** State of a supplier: the capital city of the state. */
export const STATE_CITY={SP:'São Paulo',RS:'Porto Alegre',MG:'Belo Horizonte',BA:'Salvador',PE:'Recife',AM:'Manaus'};

// ---------- projection ----------
const LON0=-75,LAT0=6,KX=19.3,KY=20;
export const WORLD={w:(75-30)*KX,h:(6+36)*KY};
/** [lon,lat] to the map plane (units are about 1/20 of a degree). */
export const proj=(lon,lat)=>[(lon-LON0)*KX,(LAT0-lat)*KY];
export const unproj=(x,y)=>[x/KX+LON0,LAT0-y/KY];
export const pathOf=(pts,close=true)=>pts.map((p,i)=>{const [x,y]=proj(p[0],p[1]);return (i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);}).join('')+(close?'z':'');

// ---------- geometry ----------
const R=6371;
const rad=d=>d*Math.PI/180;
/** Great-circle distance in km. */
export function haversine(a,b){
 const dLat=rad(b[1]-a[1]),dLon=rad(b[0]-a[0]),la=rad(a[1]),lb=rad(b[1]);
 const h=Math.sin(dLat/2)**2+Math.cos(la)*Math.cos(lb)*Math.sin(dLon/2)**2;
 return 2*R*Math.asin(Math.min(1,Math.sqrt(h)));
}
export const pathLength=(pts,closed=false)=>{let s=0;for(let i=1;i<pts.length;i++)s+=haversine(pts[i-1],pts[i]);if(closed&&pts.length>2)s+=haversine(pts[pts.length-1],pts[0]);return s;};
/** Area in km2 (local plane around the centroid latitude; good for areas up to a few thousand km). */
export function polygonArea(pts){
 if(pts.length<3)return 0;
 const lat0=pts.reduce((s,p)=>s+p[1],0)/pts.length,kx=Math.cos(rad(lat0))*111.32,ky=110.57;
 let a=0;
 for(let i=0;i<pts.length;i++){const p=pts[i],q=pts[(i+1)%pts.length];a+=(p[0]*kx)*(q[1]*ky)-(q[0]*kx)*(p[1]*ky);}
 return Math.abs(a)/2;
}
export function inPolygon(pt,poly){
 let c=false;
 for(let i=0,j=poly.length-1;i<poly.length;j=i++){
  const [xi,yi]=poly[i],[xj,yj]=poly[j];
  if((yi>pt[1])!==(yj>pt[1])&&pt[0]<(xj-xi)*(pt[1]-yi)/(yj-yi)+xi)c=!c;
 }
 return c;
}
export const lerp=(a,b,f)=>[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
