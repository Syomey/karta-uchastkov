import {put} from '@vercel/blob';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {read,state,write,merged,authorized,sameOrigin,token} from '../lib/store.mjs';
import {apiCall,wait} from '../lib/topnlab.mjs';
import {compactCard,comparePrices} from '../lib/price-sync.mjs';
const path='sync/prices/current.json';
const keys=createRemoteJWKSet(new URL('https://token.actions.githubusercontent.com/.well-known/jwks'));
async function save(key,data,etag){
 return put(key,JSON.stringify(data),{access:'private',addRandomSuffix:false,allowOverwrite:!!etag,...(etag?{ifMatch:etag}:{})});
}
async function workflow(req){
 const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
 if(!bearer)return false;
 try{
  const {payload}=await jwtVerify(bearer,keys,{issuer:'https://token.actions.githubusercontent.com',audience:'makrokarta-price-sync',algorithms:['RS256']});
  return payload.repository==='Syomey/karta-uchastkov'&&payload.ref==='refs/heads/main'&&payload.workflow_ref==='Syomey/karta-uchastkov/.github/workflows/prices.yml@refs/heads/main'&&['schedule','workflow_dispatch'].includes(payload.event_name);
 }catch{return false;}
}
const summary=j=>j?{run:j.run,phase:j.phase,cursor:j.cursor,totalIds:j.ids?.length,lastError:j.lastError,report:j.report}:null;
async function execute(j){
 if(j.phase==='backup'){
  const r=await state();
  j.backup='sync/prices/'+j.run+'/backup.json';
  if(!await read(j.backup))await save(j.backup,{registry:r.data,objects:merged(r.data)});
  j.phase='ids';return;
 }
 if(j.phase==='ids'){
  const ids=await apiCall(process.env.TOPNLAB_API_KEY,'get-ids',{type:'realty',action:'sale'});
  if(!Array.isArray(ids)||!ids.length||ids.some(x=>!/^\d+$/.test(String(x))))throw Error('Некорректный список ID CRM');
  const backup=(await read(j.backup)).data;
  j.ids=[...new Set([...ids.map(String),...backup.objects.map(x=>String(x.id||'')).filter(x=>/^\d+$/.test(x))])];
  j.catalogCount=new Set(ids.map(String)).size;j.cursor=0;j.cards=[];j.missing=[];j.phase='fetch';return;
 }
 if(j.phase==='fetch'){
  const ids=j.ids.slice(j.cursor,j.cursor+(j.batch||150));
  const result=await apiCall(process.env.TOPNLAB_API_KEY,'get-entities',{type:'realty',id:ids},true);
  const entities=result?.data||result;
  if(!entities||typeof entities!=='object')throw Error('Некорректный пакет CRM');
  for(const id of ids){
   const e=entities[id];
   if(!e){j.missing.push(id);continue;}
   if(String(e.id)!==id)throw Error('Несоответствие ID в пакете');
   j.cards.push(compactCard(e));
  }
  j.cursor+=ids.length;
  if(j.cursor===j.ids.length)j.phase='dry';
  return;
 }
 const r=await state(),rows=merged(r.data),at=new Date().toISOString();
 const report=comparePrices(rows,j.cards,at,!j.missing.some(id=>j.ids.indexOf(id)<j.catalogCount));
 if(!report.matched||j.cards.length+j.missing.length!==j.ids.length)throw Error('Сверка неполна');
 const root='sync/prices/'+j.run;
 if(j.phase==='dry'){
  if(!await read(root+'/dry.json'))await save(root+'/dry.json',report);
  j.phase='commit';return;
 }
 const prior=r.data.priceSync;
 if(prior?.run===j.run){j.report=prior;j.phase='done';return;}
 const dry=(await read(root+'/dry.json')).data;
 const initial=(await read(j.backup)).data.objects;
 const original=new Map(initial.map(x=>[x.cad,x]));
 const reviewed=new Map(dry.changes.map(x=>[x.cad,x]));
 for(const change of report.changes){
  const baseline=original.get(change.cad),checked=reviewed.get(change.cad);
  if(!checked||checked.id!==change.id||checked.price!==change.price||!baseline||Number(baseline.price)!==Number(change.old))throw Error('Реестр изменился во время проверки. Требуется новая сверка.');
  r.data.overrides[change.cad]={...r.data.overrides[change.cad],price:change.price,priceSource:'topnlab'};
 }
 const remaining=comparePrices(merged(r.data),j.cards,at,!j.missing.some(id=>j.ids.indexOf(id)<j.catalogCount)).updated;
 if(remaining)throw Error('Контрольная сверка не пройдена');
 const {changes,skipped,...counts}=report;
 const reportPath=root+'/result-'+token()+'.json';
 const info={...counts,missingApi:j.missing.length,run:j.run,at,remaining,backup:j.backup,reportPath};
 await save(reportPath,{...info,changes,skipped,missingIds:j.missing});
 r.data.priceSync=info;
 r.data.priceRuns=[...(r.data.priceRuns||[]),{run:j.run,at,reportPath}];
 r.data.revision++;await write(r.data,r.etag);
 j.report=info;j.phase='done';
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','private, no-store');
 try{
  const machine=await workflow(req);
  if(!machine&&(!sameOrigin(req)||!await authorized(req,true)))return res.status(403).json({error:'Только владелец'});
  const saved=await read(path);let j=saved?.data,etag=saved?.etag;
  if(req.method==='GET'){
   const last=(await state()).data.priceSync||null;
   if(req.query.action==='report'&&last)return res.json((await read(last.reportPath)).data);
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
   if(j.phase==='fetch'&&j.failures===2)j.batch=Math.max(1,Math.floor((j.batch||150)/2));
   if(j.failures>=5){await save('sync/prices/'+j.run+'/failure-'+token()+'.json',{phase:j.phase,cursor:j.cursor,at:new Date().toISOString(),error:j.lastError});j.phase='failed';}
  }
  j.leaseUntil=0;j.nextCall=Date.now()+(j.failures?15000:6100);await save(path,j,lease.etag);
  return res.json(summary(j));
 }catch{return res.status(503).json({error:'Конфликт записи или сервис временно недоступен'});}
}
