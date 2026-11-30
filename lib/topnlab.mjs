import {readFileSync} from 'node:fs';
export const DEPARTMENT='56177',OWNER='306741';
export const wait=ms=>new Promise(r=>setTimeout(r,ms));
export function cache(){return JSON.parse(readFileSync(process.cwd()+'/data/import-cache.json','utf8'));}
export function normalizeCad(value){const s=String(value||'').replace(/\s+/g,'').replace(/\./g,':').replace(/^:+|:+$/g,'');return /^\d{2}:\d{2}:\d{6,7}:\d{1,12}$/.test(s)?s:null;}
export function cadasters(e){let source=[];if(e.cadastral_num_land)source.push(e.cadastral_num_land);const list=Array.isArray(e.cadastral_numbers)?e.cadastral_numbers:[];for(const c of list){if(e.realty_type==='house'&&Number(c?.cadastral_type)!==2)continue;source.push(typeof c==='string'?c:c?.cadastral_num);}if(e.realty_type==='land'&&e.cadastral_num)source.push(e.cadastral_num);return [...new Set(source.map(normalizeCad).filter(Boolean))];}
export function unwrap(value){while(value&&typeof value==='object'&&!Array.isArray(value)&&Object.hasOwn(value,'data'))value=value.data;return value;}
export function scopeUsers(raw,structure){const users=unwrap(raw);const root=unwrap(structure);const departments=new Set();let found=false;function walk(n,inside=false){if(!n||typeof n!=='object')return;if(Array.isArray(n)){n.forEach(x=>walk(x,inside));return;}inside=inside||String(n.id)===DEPARTMENT;if(inside&&n.id!=null)departments.add(String(n.id));if(String(n.id)===DEPARTMENT)found=true;if(n.childs)walk(n.childs,inside);else for(const[k,v]of Object.entries(n))if(!['chiefs','users','phones','address'].includes(k)&&v&&typeof v==='object')walk(v,inside);}walk(root);if(!found||!Array.isArray(users))throw Error('Не удалось подтвердить отдел команды в Топнлабе.');const result=users.filter(u=>Number(u.status)===0&&departments.has(String(u.department_id))).map(u=>({id:String(u.id),name:[u.lastname,u.firstname].filter(Boolean).join(' ')}));if(!result.some(u=>u.id===OWNER))throw Error('Ответственный основной базы не найден в отделе команды.');return result;}
export function inScope(e,users){return users.some(u=>u.id===String(e.user_id))&&String(e.department_id)===DEPARTMENT;}
export function createObject(e,cad,users,stored){const a=e.address||{},vill=String(a.place_name||a.city_name||'').trim();let sheet=stored.villages[vill]||'';if(cad.startsWith('90:15:'))sheet='м.о. Алушта';if(cad.startsWith('90:22:'))sheet='г.о. Симферополь';const price=Number(e.price),land=Number(e.area_land),areaType=String(e.area_land_type||'').toLowerCase();const area=land>0?(areaType==='3'||areaType.includes('га')||areaType==='hectare'?land*10000:areaType==='1'||areaType.includes('м2')||areaType==='m2'?land:land*100):null;const geometry=stored.nspd[cad]||{};const cachedGeometry=hasBoundary(geometry.g)?geometry.g:null;const coords=[Number(e.longitude??a.longitude),Number(e.latitude??a.latitude)];const point=coords[0]>=32.4&&coords[0]<=36.7&&coords[1]>=44.3&&coords[1]<=46.3?{type:'Point',coordinates:coords}:null;return {cad,id:String(e.id),price:Number.isFinite(price)&&price>0?price:null,priceSource:'topnlab',vill,sheet,kind:e.realty_type==='house'?'дом':'участок',title:String(e.ad_title||e.title||(e.realty_type==='house'?'Дом':'Участок')).slice(0,1000),agent:users.find(u=>u.id===String(e.user_id))?.name||'',src:String(e.user_id)===OWNER?'topnlab':'subordinates',addr:geometry.addr||[a.region_name,a.region_district_name,vill,a.street_name,a.house].filter(Boolean).join(', '),area:geometry.area??area,cost:geometry.cost??null,cat:geometry.cat||'',use:geometry.use||'',g:cachedGeometry||point,geometrySource:cachedGeometry?'nspd':point?'topnlab':'none',_needsGeometry:!cachedGeometry};}
export function decodeGeometry(data,cad){const features=data?.data?.features||data?.features||[];const f=features.find(f=>normalizeCad(f.properties?.options?.cad_num)===cad);if(!f?.geometry)return null;const o=f.properties.options;const convert=c=>{if(!Array.isArray(c))throw Error('Invalid geometry');if(Array.isArray(c[0]))return c.map(convert);if(!Number.isFinite(c[0])||!Number.isFinite(c[1]))throw Error('Invalid coordinate');const x=c[0],y=c[1];const p=Math.abs(x)>180||Math.abs(y)>90?[x/20037508.34*180,Math.atan(Math.exp(y/20037508.34*Math.PI))*360/Math.PI-90]:[x,y];if(p[0]<32.4||p[0]>36.7||p[1]<44.3||p[1]>46.3)throw Error('Outside map');return p.map(v=>Math.round(v*1e6)/1e6);};try{return {g:{type:f.geometry.type,coordinates:convert(f.geometry.coordinates)},geometrySource:'nspd',area:Number(o.specified_area||o.declared_area)||null,cost:Number(o.cost_value)||null,addr:o.readable_address||'',cat:o.land_record_category_type||'',use:o.permitted_use_established_by_document||''};}catch{return null;}}
export function inspectEntities(job,entities,current,stored){const byCad=new Map(current.map(d=>[d.cad,d]));for(const d of job.candidates)byCad.set(d.cad,d);for(const e of Object.values(entities)){if(!e?.id)continue;job.seenIds.push(String(e.id));if(!inScope(e,job.users)){job.counts.outsideTeam++;continue;}if(!['land','house'].includes(e.realty_type)||e.action!=='sale'||Number(e.basket_id)>0){job.counts.inactive++;continue;}job.counts.team++;const cads=cadasters(e);if(!cads.length){job.review.push({id:String(e.id),reason:e.realty_type==='house'?'no_land_cad':'no_cad',address:String(e.address?.place_name||'')});job.counts.noCad++;continue;}for(const cad of cads){if(!cad.startsWith('90:')){job.counts.outsideRegion++;continue;}const old=byCad.get(cad);if(old){if(String(old.id||'')!==String(e.id)){job.review.push({id:String(e.id),cad,existingId:old.id||'',reason:old.id?'cad_conflict':'missing_id'});job.counts.conflicts++;}else job.counts.existing++;continue;}const d=createObject(e,cad,job.users,stored);job.candidates.push(d);byCad.set(cad,d);}}
}
export function summary(job){if(!job)return {phase:'idle'};return {id:job.id,phase:job.phase,startedAt:job.startedAt,finishedAt:job.finishedAt,total:job.ids.length,processed:job.cursor,geometryTotal:job.geometryIds?.length||0,geometryProcessed:job.geometryCursor||0,counts:job.counts,teamSize:job.users.length,lastError:job.lastError||'',waitMs:Math.max(0,(job.nextApiAt||0)-Date.now()),report:job.phase==='done'?job.report:undefined};}
export async function apiCall(key,path,params={},post=false){if(!key)throw Error('Не настроен ключ API Топнлаба.');const url=new URL('https://agencies-p.topnlab.ru/public/'+path);const init={signal:AbortSignal.timeout(25000),headers:{Accept:'application/json'}};if(post){init.method='POST';init.headers['Content-Type']='application/json';init.body=JSON.stringify({key,...params});}else{url.search=new URLSearchParams({key,...params}).toString();}let r;try{r=await fetch(url,init);}catch{throw Object.assign(Error('Топнлаб временно недоступен. Нажмите «Продолжить загрузку».'),{httpStatus:503});}if(!r.ok){const e=Error('Топнлаб вернул ошибку '+r.status+'. Загрузку можно продолжить.');e.httpStatus=r.status;throw e;}let data;try{data=await r.json();}catch{throw Object.assign(Error('Топнлаб не успел передать пакет. Повторяем загрузку.'),{httpStatus:503});}if(data.error||data.status==='error')throw Error('Топнлаб не принял запрос.');return unwrap(data);}
export function hasBoundary(geometry){
  return ['Polygon','MultiPolygon'].includes(geometry?.type) && geometry.coordinates?.length > 0;
}

export async function getGeometry(cad, point){
  const baseUrl='https://nspd.gov.ru/api/geoportal';
  const headers={Accept:'application/json',Referer:'https://nspd.gov.ru/map','X-TIMEZONE':'Europe/Moscow'};
  async function request(url, options={}){
    try{
      const response=await fetch(url,{headers,signal:AbortSignal.timeout(6000),...options});
      return response.ok ? decodeGeometry(await response.json(),cad) : null;
    }catch{return null;}
  }
  const found=await request(baseUrl+'/v2/search/geoportal?thematicSearchId=1&query='+encodeURIComponent(cad));
  if(hasBoundary(found?.g))return found;
  const [lon,lat]=point?.type==='Point'&&Array.isArray(point.coordinates)?point.coordinates:[];
  if(!Number.isFinite(lon)||!Number.isFinite(lat)||lon<32.4||lon>36.7||lat<44.3||lat>46.3)return found;
  const x=lon*20037508.34/180;
  const y=Math.log(Math.tan((90+lat)*Math.PI/360))*20037508.34/Math.PI;
  const r=250;
  const ring=[[x-r,y-r],[x+r,y-r],[x+r,y+r],[x-r,y+r],[x-r,y-r]];
  const geometry={type:'Polygon',coordinates:[ring],crs:{type:'name',properties:{name:'EPSG:3857'}}};
  const geom={type:'FeatureCollection',features:[{type:'Feature',geometry,properties:{}}]};
  const spatial=await request(baseUrl+'/v1/intersects?typeIntersect=fullObject',{
    method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({geom,categories:[{id:36368}]})
  });
  return hasBoundary(spatial?.g)?spatial:found;
}
