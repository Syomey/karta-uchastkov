import {put} from '@vercel/blob';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {read,state,write,merged,authorized,sameOrigin,token} from '../lib/store.mjs';
import {apiCall,wait} from '../lib/topnlab.mjs';
import {compactCard,comparePrices} from '../lib/price-sync.mjs';
const path='sync/prices/current.json';
const keys=createRemoteJWKSet(new URL('https://token.actions.githubusercontent.com/.well-known/jwks'));
async function save(key,data,etag){
 const ephemeral=/\/dry\.json$/.test(key);
 return put(key,JSON.stringify(data),{...(ephemeral?{ttlDays:7}:{}),access:'private',addRandomSuffix:false,allowOverwrite:!!etag,...(etag?{ifMatch:etag}:{})});
}
async function workflow(req){
 const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
 if(!bearer)return false;
 try{
  const {payload}=await jwtVerify(bearer,keys,{issuer:'https://token.actions.githubusercontent.com',audience:'makrokarta-price-sync',algorithms:['RS256']});
  return payload.repository==='Syomey/karta-uchastkov'&&payload.ref==='refs/heads/main'&&payload.workflow_ref==='Syomey/karta-uchastkov/.github/workflows/prices.yml@refs/heads/main'&&['schedule','workflow_dispatch'].includes(payload.event_name);
 }catch{return false;}
}
const summary=j=>j?{run:j.run,phase:j.phase,cursor:j.cursor,totalIds:j.totalIds||j.ids?.length,mapCount:j.mapCount,received:j.received,backup:j.backup,lastError:j.lastError,report:j.report}:null;
async function execute(j){
 if(j.phase==='backup'){
  const r=await state();
  j.backup='sync/prices/'+j.run+'/backup.json';
  if(!await read(j.backup))await save(j.backup,{registry:r.data,objects:merged(r.data)});
  j.phase='ids';return;
 }
 const root='sync/prices/'+j.run;
 // A job started by the former catalog-wide version has no ID list: rebuild it from the backup.
 if(j.phase==='fetch'&&!Array.isArray(j.ids))j.phase='ids';
 if(j.phase==='ids'){
  // Only cards of map objects are requested, by their Topnlab IDs.
  const objects=(await read(j.backup)).data.objects;
  j.ids=[...new Set(objects.map(x=>String(x.id||'')).filter(x=>/^\d+$/.test(x)))];
  if(!j.ids.length)throw Error('На карте нет объектов с ID Topnlab');
  j.mapCount=objects.length;j.totalIds=j.ids.length;
  j.cursor=0;j.received=0;j.cards=[];j.missing=[];j.phase='fetch';return;
 }
 if(j.phase==='fetch'){
  const ids=j.ids.slice(j.cursor,j.cursor+(j.batch||300));
  const result=await apiCall(process.env.TOPNLAB_API_KEY,'get-entities',{type:'realty',id:ids},true);
  const entities=result?.data||result;
  if(!entities||typeof entities!=='object'||!ids.length)throw Error('Некорректный пакет CRM');
  const batch=[],missing=[];
  for(const id of ids){
   const e=entities[id];
   if(!e){missing.push(id);continue;}
   if(String(e.id)!==id)throw Error('Несоответствие ID в пакете');
   batch.push(compactCard(e));
  }
  j.cards.push(...batch);j.missing.push(...missing);
  j.received+=batch.length;j.cursor+=ids.length;
  if(j.cursor===j.totalIds){delete j.ids;j.phase='dry';}
  return;
 }
 if(j.phase==='verify'){
  const ids=j.verifyIds.slice(j.verified,j.verified+100);
  if(ids.length){
   const result=await apiCall(process.env.TOPNLAB_API_KEY,'get-entities',{type:'realty',id:ids},true);
   const entities=result?.data||result;
   if(!entities||typeof entities!=='object')throw Error('Ошибка повторной выгрузки');
   const batch=ids.flatMap(id=>entities[id]&&String(entities[id].id)===id?[compactCard(entities[id])]:[]);
   j.second.push(...batch);j.verified+=ids.length;return;
  }
  const r=await state(),rows=merged(r.data),latest=new Map(j.second.map(x=>[x.id,x]));
  const verified=comparePrices(rows,j.cards.map(card=>latest.get(card.id)||{...card,sale:false}),new Date().toISOString());
  const check={at:new Date().toISOString(),received:j.second.length,remaining:verified.updated,matched:verified.matched,unmatched:verified.unmatched,errors:verified.errors};
  const key=root+'/verification-'+token()+'.json';
  await save(key,{...check,changes:verified.changes,skipped:verified.skipped});
  r.data.priceSync={...r.data.priceSync,remaining:check.remaining,verification:check,verificationPath:key};
  await write(r.data,r.etag);
  j.report=r.data.priceSync;j.phase='done';return;
 }
 const r=await state(),rows=merged(r.data),at=new Date().toISOString();
 const report=comparePrices(rows,j.cards,at);
 if(!report.matched||j.received+j.missing.length!==j.totalIds)throw Error('Сверка неполна');
 report.received=j.received;
 if(j.phase==='dry'){
  if(!await read(root+'/dry.json'))await save(root+'/dry.json',report);
  j.phase='commit';return;
 }
 const prior=r.data.priceSync;
 if(prior?.run===j.run){beginVerification(j);return;}
 const dry=(await read(root+'/dry.json')).data;
 const initial=(await read(j.backup)).data.objects;
 const original=new Map(initial.map(x=>[x.cad,x]));
 const reviewed=new Map(dry.changes.map(x=>[x.cad,x]));
 for(const change of report.changes){
  const baseline=original.get(change.cad),checked=reviewed.get(change.cad);
  if(!checked||checked.id!==change.id||checked.price!==change.price||!baseline||Number(baseline.price)!==Number(change.old))throw Error('Реестр изменился во время проверки. Требуется новая сверка.');
  r.data.overrides[change.cad]={...r.data.overrides[change.cad],price:change.price,priceSource:'topnlab'};
 }
 const remaining=comparePrices(merged(r.data),j.cards,at).updated;
 if(remaining)throw Error('Контрольная сверка не пройдена');
 const {changes,skipped,...counts}=report;
 const reportPath=root+'/result-'+token()+'.json';
 const info={...counts,missingApi:j.missing.length,run:j.run,at,remaining,backup:j.backup,reportPath};
 await save(reportPath,{...info,changes,skipped,missingIds:j.missing});
 r.data.priceSync=info;
 r.data.priceRuns=[...(r.data.priceRuns||[]),{run:j.run,at,reportPath}];
 r.data.revision++;await write(r.data,r.etag);
 beginVerification(j);
}
function beginVerification(j){
 j.verifyIds=j.cards.map(card=>card.id);
 j.verified=0;j.second=[];j.phase='verify';
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','private, no-store');
 try{
  const machine=await workflow(req);
  if(!machine&&(!sameOrigin(req)||!await authorized(req,true)))return res.status(403).json({error:'Только владелец'});
  const saved=await read(path);let j=saved?.data,etag=saved?.etag;
  if(req.method==='GET'){
   const last=(await state()).data.priceSync||null;
   if(req.query.action==='changes'&&last){
    const detail=(await read(last.reportPath)).data;
    const columns=['ID Topnlab','Кадастровый номер','Старая цена','Новая цена','Разница ₽','Разница %'];
    const values=detail.changes.map(x=>[x.id,x.cad,x.old,x.price,x.delta,x.percent]);
    res.setHeader('Content-Type','text/csv; charset=utf-8');
    res.setHeader('Content-Disposition','attachment; filename="topnlab-prices.csv"');
    return res.send('\uFEFF'+[columns,...values].map(row=>row.map(x=>'"'+String(x??'').replaceAll('"','""')+'"').join(';')).join('\r\n'));
   }
   if(req.query.action==='report'&&last){
    const detail=(await read(last.reportPath)).data;
    if(req.query.page!==undefined){
     const start=Math.max(0,Number(req.query.page)||0)*20;
     return res.json({changes:detail.changes.slice(start,start+20),total:detail.changes.length});
    }
    return res.json({...detail,...last});
   }
   return res.json({job:summary(j),last});
  }
  if(req.method!=='POST')return res.status(405).end();
  if(req.query.action==='start'){
   if(!j||['done','failed'].includes(j.phase)){
    j={run:token(),phase:'backup',cursor:0,leaseUntil:0};await save(path,j,etag);
   }
   return res.json(summary(j));
  }
  if(!j)return res.status(409).json({error:'Нет задания'});
  if(j.leaseUntil>Date.now()||['done','failed'].includes(j.phase))return res.json(summary(j));
  j.leaseUntil=Date.now()+55000;const lease=await save(path,j,etag);
  try{
   await wait(Math.max(0,(j.nextCall||0)-Date.now()));
   await execute(j);j.failures=0;j.lastError=null;
  }catch(e){
   j.failures=(j.failures||0)+1;j.lastError=e.httpStatus?'CRM HTTP '+e.httpStatus:'Ошибка этапа '+j.phase;
   if(j.phase==='fetch'&&e.httpStatus>=500&&j.failures>=2&&(j.batch||300)>15){j.batch=Math.max(15,Math.floor((j.batch||300)/2));j.failures=1;}
   if(j.failures>=5){await save('sync/prices/'+j.run+'/failure-'+token()+'.json',{phase:j.phase,cursor:j.cursor,at:new Date().toISOString(),error:j.lastError});j.phase='failed';}
  }
  j.leaseUntil=0;j.nextCall=Date.now()+(j.failures?15000:6100);await save(path,j,lease.etag);
  return res.json(summary(j));
 }catch{return res.status(503).json({error:'Конфликт записи или сервис временно недоступен'});}
}
