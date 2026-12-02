import {put} from '@vercel/blob';
import {authorized,sameOrigin,state,write,merged,read,token} from '../lib/store.mjs';
import {scopeUsers,cache,inspectEntities,summary,apiCall,getGeometry,hasBoundary,normalizeCad,wait} from '../lib/topnlab.mjs';
const PATH='sync/topnlab-job.json';
const DAY=86400000;
const MAX_RECHECKS=12;
async function saveJob(job,etag){return put(PATH,JSON.stringify(job),{access:'private',abortSignal:AbortSignal.timeout(10000),addRandomSuffix:false,allowOverwrite:!!etag,...(etag?{ifMatch:etag}:{})});}
async function checkpoint(job){await put('sync/topnlab-checkpoint.json',JSON.stringify({seenIds:[...new Set(job.seenIds)],startedAt:job.startedAt,finishedAt:job.finishedAt}),{access:'private',abortSignal:AbortSignal.timeout(10000),addRandomSuffix:false,allowOverwrite:true});}

function prepareGeometry(job){
  job.geometryIds=[...new Set([...job.candidates.filter(d=>d._needsGeometry).map(d=>d.cad),...Object.keys(job.boundaryTargets||{})])];
  job.phase=job.geometryIds.length?'geometry':'commit';
}

async function scheduledImport(res){
  const job=(await read(PATH))?.data;
  const today=Math.floor(Date.now()/DAY);
  const lastDay=Math.floor(Date.parse(job?.lastScheduledAt)/DAY);
  if((!job||job.phase==='done') && today<lastDay+3)return res.json({status:'not_due',nextDay:lastDay+3});
  let action=!job||['done','preparing'].includes(job.phase)?'start':'step';
  const deadline=Date.now()+215000;
  let latest;
  while(Date.now()<deadline){
    const result={code:200,status(code){this.code=code;return this;},json(data){return data;}};
    latest=await importAction(action,result,true);
    if(result.code>=400)return res.status(result.code).json(latest);
    if(latest.phase==='done'||latest.phase==='preparing')break;
    const waitMs=Math.max(0,latest.waitMs||0);
    if(Date.now()+waitMs>=deadline)break;
    await wait(waitMs);
    action='step';
  }
  return res.json(latest);
}

export default async function handler(req,res){res.setHeader('Cache-Control','private, no-store');
 if(req.query.action==='scheduled'){
  if(req.method!=='GET'||!process.env.CRON_SECRET||req.headers.authorization!=='Bearer '+process.env.CRON_SECRET)
    return res.status(401).json({error:'Нет доступа.'});
  if(!process.env.TOPNLAB_API_KEY)return res.status(503).json({error:'Не настроен ключ API Топнлаба.'});
  try{return await scheduledImport(res);}
  catch{return res.status(503).json({error:'Автозагрузка временно недоступна.'});}
 }
 if(!await authorized(req,true)||!process.env.EDITOR_PASSWORD||req.headers['x-editor-password']!==process.env.EDITOR_PASSWORD||!sameOrigin(req))return res.status(403).json({error:'Доступно только владельцу в редакторе.'});
 const action=req.query.action||'status';
 if(req.method==='GET'){
  const job=(await read(PATH))?.data;
  if(action!=='report')return res.json(summary(job));
  const {data}=await state();
  const history=Object.entries(data.syncReports||{}).reverse().slice(0,30).map(([id,report])=>({id,...report}));
  return res.json({summary:summary(job),review:job?.review||[],history});
 }
 if(req.method!=='POST')return res.status(405).end();
 if(!process.env.TOPNLAB_API_KEY)return res.status(503).json({error:'Не настроен ключ API Топнлаба.'});
 return importAction(action,res);
}

async function importAction(action,res,scheduled=false){
 let job,lease;
 try{
 const saved=await read(PATH);job=saved?.data;
 if(action==='start'){
  if(scheduled&&job?.phase==='done'&&Math.floor(Date.now()/DAY)<Math.floor(Date.parse(job.lastScheduledAt)/DAY)+3)
    return res.json(summary(job));
  if(job&&job.phase!=='done'&&(job.phase!=='preparing'||Date.now()-Date.parse(job.startedAt)<120000))return res.json(summary(job));
  const cp=(await read('sync/topnlab-checkpoint.json'))?.data;
  const lastScheduledAt=job?.lastScheduledAt;
  job={id:token(),phase:'preparing',startedAt:new Date().toISOString(),ids:[],seenIds:cp?.seenIds||[],cursor:0,users:[],candidates:[],review:[],geometryIds:[],geometryCursor:0,counts:{team:0,existing:0,outsideTeam:0,outsideRegion:0,inactive:0,noCad:0,conflicts:0,missingApi:0,geometryMissing:0,added:0},nextApiAt:Date.now()};
  job.trigger=scheduled?'scheduled':'manual';
  job.lastScheduledAt=scheduled?job.startedAt:lastScheduledAt;
  job.boundaryTargets={};
  job.boundaryResults={};
  const lock=await saveJob(job,saved?.etag);lease=lock.etag;
  const call=async(...args)=>{await wait(Math.max(0,job.nextApiAt-Date.now()));job.nextApiAt=Date.now()+6100;return apiCall(process.env.TOPNLAB_API_KEY,...args);};
  const users=await call('getUsers/'),structure=await call('getStructure/');job.users=scopeUsers(users,structure);
  const ids=new Set();
  const checkpointDate=Date.parse(cp?.startedAt||cp?.finishedAt);
  const from=scheduled?new Date(Number.isFinite(checkpointDate)?checkpointDate-DAY:Date.now()-3*DAY).toISOString().slice(0,10):null;
  for(const realty_type of ['land','house']){
    const params={type:'realty',realty_type,action:'sale'};
    if(from)params.manual_update_from=from;
    const list=await call('get-ids',params);
    if(!Array.isArray(list))throw Error('Не удалось получить список ID Топнлаба.');
    list.forEach(id=>ids.add(String(id)));
  }
  const changed=new Set();
  if(!scheduled&&Number.isFinite(checkpointDate)){
    for(const realty_type of ['land','house']){
      const list=await call('get-ids',{type:'realty',realty_type,action:'sale',manual_update_from:new Date(checkpointDate-DAY).toISOString().slice(0,10)});
      if(!Array.isArray(list))throw Error('Не удалось получить изменённые ID.');
      list.forEach(id=>changed.add(String(id)));
    }
  }
  const {data:registry}=await state();
  const current=merged(registry),existing=new Set(current.filter(d=>d.id).map(d=>String(d.id))),seen=new Set(job.seenIds);
  const attempts=registry.nspdAttempts||{};
  const pending=new Map(current.filter(d=>d.id&&(!d.kind||['участок','дом'].includes(d.kind))&&normalizeCad(d.cad)===d.cad&&d.cad.startsWith('90:')&&!hasBoundary(d.g)).map(d=>[d.cad,d]));
  const retryOrder=d=>Date.parse(attempts[d.cad]||d.nspdCheckedAt)||0;
  for(const d of [...pending.values()].sort((a,b)=>retryOrder(a)-retryOrder(b)).slice(0,MAX_RECHECKS))
    job.boundaryTargets[d.cad]={point:d.g?.type==='Point'?d.g:null};
  job.ids=[...ids].filter(id=>!existing.has(id)&&(scheduled||!seen.has(id)||changed.has(id))).sort((a,b)=>Number(b)-Number(a));
  job.counts.existing=existing.size;
  if(job.ids.length)job.phase='scan';else prepareGeometry(job);
  await saveJob(job,lease);lease=null;return res.json(summary(job));
 }
 if(action!=='step'||!job)return res.status(400).json({error:'Сначала начните загрузку.'});
 if(job.phase==='done')return res.json(summary(job));
 if(job.phase==='preparing')return res.status(409).json({error:'Подготовка списка ещё выполняется. Повторите через несколько секунд.'});
 if(job.leaseUntil>Date.now())return res.status(409).json({error:'Этот пакет уже обрабатывается. Повторите через минуту.'});
 if(job.nextApiAt>Date.now())return res.json(summary(job));
 job.leaseUntil=Date.now()+90000;job.lastError='';const locked=await saveJob(job,saved.etag);lease=locked.etag;
 if(job.phase==='scan'){
  const ids=job.ids.slice(job.cursor,job.cursor+(job.batchSize||150));job.nextApiAt=Date.now()+6100;
  let response;
  try{response=await apiCall(process.env.TOPNLAB_API_KEY,'get-entities',{type:'realty',id:ids},true);job.failures=0;}catch(e){
   if(!(e.httpStatus===429||e.httpStatus>=500))throw e;
   job.failures=ids.length===1&&e.httpStatus===500?3:(job.failures||0)+1;job.nextApiAt=Date.now()+15000;job.lastError='Топнлаб временно недоступен, повторяем пакет.';
   if(job.failures>=3){if(ids.length>1){job.batchSize=Math.max(1,Math.floor(ids.length/2));job.failures=0;}else{job.review.push({id:ids[0],reason:'api_error'});job.counts.missingApi++;job.cursor++;job.failures=0;job.batchSize=1;job.nextApiAt=Date.now()+6100;if(job.cursor>=job.ids.length)prepareGeometry(job);}}
   job.leaseUntil=0;await saveJob(job,lease);lease=null;return res.json(summary(job));
  }
  const entities=response.data||response;
  const missing=ids.filter(id=>!entities[id]);
  job.counts.missingApi+=missing.length;
  for(const id of missing)job.review.push({id,reason:'missing_api'});
  inspectEntities(job,entities,merged((await state()).data),cache());job.cursor+=ids.length;
  if(job.cursor>=job.ids.length)prepareGeometry(job);
 }else if(job.phase==='geometry'){
  const stored=cache().nspd;
  const batch=job.geometryIds.slice(job.geometryCursor,job.geometryCursor+3);
  job.boundaryResults??={};
  for(let i=0;i<batch.length;i++){
    if(i)await wait(2500);
    const cad=batch[i];
    const candidate=job.candidates.find(d=>d.cad===cad);
    const cached=stored[cad];
    const result=hasBoundary(cached?.g)?{...cached,geometrySource:'nspd'}:await getGeometry(cad,candidate?.g||job.boundaryTargets?.[cad]?.point);
    const found=hasBoundary(result?.g);
    const checkedAt=new Date().toISOString();
    if(candidate){
      for(const key of ['area','cost','addr','cat','use']){
        if(result?.[key]!=null&&result[key]!=='')candidate[key]=result[key];
      }
      if(found)Object.assign(candidate,{g:result.g,geometrySource:'nspd',geometryUpdatedAt:checkedAt,nspdBoundaryStatus:'available'});
      candidate.nspdCheckedAt=checkedAt;
    }
    if(!candidate)job.boundaryResults[cad]={result,checkedAt};
    if(found)job.counts.geometryFound=(job.counts.geometryFound||0)+1;
    else{
      job.counts.geometryMissing++;
      job.review.push({cad,reason:'boundary_unavailable'});
    }
    job.geometryCursor++;
  }
  job.nextApiAt=Date.now()+2500;
  if(job.geometryCursor>=job.geometryIds.length)job.phase='commit';
 }else if(job.phase==='commit'){
  const r=await state(),s=r.data;const prior=s.syncReports?.[job.id];
  if(prior){job.report=prior;job.counts.added=prior.added;}else{
   const current=merged(s),byCad=new Map(current.map(d=>[d.cad,d]));const beforeAdditions=structuredClone(s.additions||{});let added=0;
   for(const candidate of job.candidates){if(byCad.has(candidate.cad)){const existing=byCad.get(candidate.cad);if(String(existing.id)!==candidate.id){job.counts.conflicts++;job.review.push({id:candidate.id,cad:candidate.cad,existingId:existing.id||'',reason:'cad_conflict'});}continue;}const {_needsGeometry,...d}=candidate;s.additions??={};s.additions[d.cad]=d;byCad.set(d.cad,d);added++;}
   const before=structuredClone(s.overrides);
   let enriched=0;
   for(const [cad,{result,checkedAt}] of Object.entries(job.boundaryResults||{})){
     s.nspdAttempts??={};
     s.nspdAttempts[cad]=checkedAt;
     const existing=byCad.get(cad);
     if(!existing||hasBoundary(existing.g)||s.overrides[cad]?.g||!result)continue;
     const patch={};
     if(hasBoundary(result.g))Object.assign(patch,{g:result.g,geometrySource:'nspd',geometryUpdatedAt:checkedAt,nspdBoundaryStatus:'available',nspdCheckedAt:checkedAt});
     for(const key of ['area','cost','addr','cat','use']){
       if((existing[key]==null||existing[key]==='')&&result[key]!=null&&result[key]!=='')patch[key]=result[key];
     }
     if(Object.keys(patch).length){s.overrides[cad]={...s.overrides[cad],...patch};enriched++;}
   }
   job.counts.added=added;
   job.report={...job.counts,enriched,checked:job.cursor,teamSize:job.users.length,startedAt:job.startedAt,finishedAt:new Date().toISOString(),trigger:job.trigger||'manual'};
   s.syncReports??={};s.syncReports[job.id]=job.report;
   if(added||enriched)s.history.unshift({id:token(),at:job.report.finishedAt,count:added+enriched,before,beforeAdditions,label:'Импорт Топнлаба и границы НСПД'});
   s.revision++;await write(s,r.etag);
  }
  job.finishedAt=job.report.finishedAt||new Date().toISOString();await checkpoint(job);job.phase='done';
 }
 job.leaseUntil=0;await saveJob(job,lease);lease=null;return res.json(summary(job));
 }catch(e){if(job&&lease){job.leaseUntil=0;job.lastError=e.constructor.name==='BlobPreconditionFailedError'?'Данные изменились, повторите загрузку.':String(e.message||'Загрузку можно продолжить.').slice(0,220);if(job.phase==='preparing')job.startedAt='1970-01-01T00:00:00Z';try{await saveJob(job,lease);}catch{}}
 const conflict=e.constructor.name==='BlobPreconditionFailedError';return res.status(conflict?409:503).json({error:conflict?'Данные изменились. Нажмите «Продолжить загрузку».':job?.lastError||'Загрузка временно недоступна. Её можно продолжить.'});}
}
