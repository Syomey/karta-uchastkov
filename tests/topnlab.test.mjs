import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as logic from '../lib/topnlab.mjs';
import {base as staticBase,merged} from '../lib/store.mjs';
const original=staticBase(),combined=merged({overrides:{},additions:{'test-new':{cad:'test-new',id:'test'}}});assert.equal(combined.length,original.length+1);assert.deepEqual(combined.slice(0,original.length),original);
const users={data:[{id:306741,lastname:'Owner',status:0,department_id:56177},{id:22,lastname:'Agent',status:0,department_id:56177},{id:33,status:2,department_id:56177},{id:44,status:0,department_id:999}]};
const structure={data:[{id:56177,childs:[]}]};const team=logic.scopeUsers(users,structure);assert.equal(team.length,2);assert.equal(logic.scopeUsers({status:'success',data:users},{status:'success',data:structure}).length,2);assert.throws(()=>logic.scopeUsers(users,{data:[]}));
assert.equal(logic.normalizeCad(' 90.12.040401.154 '),'90:12:040401:154');assert.equal(logic.normalizeCad('90:12:040401:999999999999999'),null);
assert.deepEqual(logic.cadasters({realty_type:'house',cadastral_numbers:[{cadastral_num:'90:12:040401:154',cadastral_type:1}]}),[]);
assert.deepEqual(logic.cadasters({realty_type:'house',cadastral_num_land:'90:12:040401:154',cadastral_numbers:[{cadastral_num:'90:12:040401:154',cadastral_type:2}]}),['90:12:040401:154']);
const base=[{cad:'90:12:040401:1',id:'1',price:999,agent:'manual'}];
const entity=(id,cad,extra={})=>({id,user_id:22,department_id:56177,realty_type:'land',action:'sale',price:100,area_land:6,latitude:44.9,longitude:34.1,cadastral_numbers:cad?[{cadastral_num:cad,cadastral_type:2}]:[],...extra});
const entities={'2':entity(2,'90:12:040401:2'),'3':entity(3,null),'4':entity(4,'90:12:040401:1'),'5':entity(5,'90:12:040401:5',{user_id:44}),'6':entity(6,'77:12:040401:6'),'7':entity(7,'90:12:040401:7',{basket_id:1})};
assert.equal(logic.createObject(entity(9,'90:12:040401:9',{area_land_type:1}), '90:12:040401:9',team,{nspd:{},villages:{}}).area,6);assert.equal(logic.createObject(entity(9,'90:12:040401:9',{area_land_type:3}), '90:12:040401:9',team,{nspd:{},villages:{}}).area,60000);
const job={users:team,seenIds:[],candidates:[],review:[],counts:{team:0,outsideTeam:0,inactive:0,noCad:0,outsideRegion:0,conflicts:0,existing:0}};logic.inspectEntities(job,entities,base,{nspd:{},villages:{}});assert.equal(job.candidates.length,1);assert.equal(job.candidates[0].area,600);assert.equal(job.candidates[0].geometrySource,'topnlab');assert.equal(job.counts.noCad,1);assert.equal(job.counts.conflicts,1);assert.equal(job.counts.outsideTeam,1);assert.equal(job.counts.outsideRegion,1);assert.equal(base[0].price,999);
assert.equal(logic.decodeGeometry({features:[{properties:{options:{cad_num:'90:12:040401:99'}},geometry:{type:'Point',coordinates:[34,44.9]}}]},'90:12:040401:2'),null);
let transient=true;let savedJob,etag=0,state={revision:0,overrides:{'90:12:040401:1':{price:888}},history:[]},check;
const fakePut=async(path,body,options)=>{if(path.includes('checkpoint')){check=JSON.parse(body);return {};}if(options.ifMatch)assert.equal(options.ifMatch,String(etag));savedJob=JSON.parse(body);etag++;return {etag:String(etag)};};
const geometryFixture=new Map();
let advanceClock=()=>{};
globalThis.fixture={...logic,cache:()=>({nspd:{},villages:{}}),wait:async ms=>advanceClock(ms),apiCall:async(key,path,params)=>{if(path==='getUsers/')return users;if(path==='getStructure/')return structure;if(path==='get-ids')return ['1','2','3','4','5','6','7'];if(path==='get-entities'){if(params.id.includes('bad'))throw Object.assign(Error('Broken record'),{httpStatus:500});if(transient){transient=false;throw Object.assign(Error('Temporary'),{httpStatus:500})}return entities;}throw Error('Unexpected API path')},getGeometry:async cad=>geometryFixture.get(cad)||null,put:fakePut,authorized:req=>req.headers.authorization==='owner',sameOrigin:()=>true,state:async()=>({data:structuredClone(state),etag:'state'}),write:async next=>{state=structuredClone(next)},merged:s=>[...base,...Object.values(s.additions||{})].map(d=>({...d,...s.overrides[d.cad]})),read:async path=>path.includes('checkpoint')?(check?{data:check}:null):savedJob?{data:structuredClone(savedJob),etag:String(etag)}:null,token:()=>String(Math.random())};
process.env.EDITOR_PASSWORD='test';process.env.TOPNLAB_API_KEY='test-key';const source=fs.readFileSync(new URL('../api/topnlab.mjs',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm,'');const names=Object.keys(globalThis.fixture).join(',');const {default:handler}=await import('data:text/javascript;base64,'+Buffer.from('const {'+names+'}=globalThis.fixture;\n'+source).toString('base64'));
async function call(action,authorization='owner'){const req={query:{action},method:'POST',headers:{authorization,'x-editor-password':'test'}},res={code:200,setHeader(){},status(c){this.code=c;return this},json(d){this.data=d;return this},end(){}};if(savedJob)savedJob.nextApiAt=0;await handler(req,res);return res;}
assert.equal((await call('start','viewer')).code,403);assert.equal((await call('start')).code,200);assert.equal(savedJob.ids.length,6);assert.equal((await call('step')).code,200);assert.equal(savedJob.cursor,0);assert.equal(savedJob.failures,1);assert.equal((await call('step')).code,200);assert.equal(savedJob.phase,'geometry');await call('step');assert.equal(savedJob.phase,'commit');await call('step');assert.equal(savedJob.phase,'done');assert.equal(savedJob.counts.added,1);assert.equal(state.additions['90:12:040401:2'].id,'2');assert.equal(state.overrides['90:12:040401:1'].price,888);assert.equal(state.history.length,1);assert.deepEqual(state.history[0].beforeAdditions,{});await call('step');assert.equal(state.history.length,1);assert(check.finishedAt);
savedJob={...savedJob,id:'broken-test',phase:'scan',ids:['bad'],cursor:0,geometryIds:[],geometryCursor:0,boundaryTargets:{},candidates:[],review:[],counts:{...savedJob.counts,missingApi:0},batchSize:1,failures:0,leaseUntil:0};await call('step');assert.equal(savedJob.phase,'commit');assert.equal(savedJob.counts.missingApi,1);assert.equal(savedJob.review[0].reason,'api_error');
const polygon={type:'Polygon',coordinates:[[[34,44.9],[34.0001,44.9],[34.0001,44.9001],[34,44.9]]]};
const cad=base[0].cad;
const originalFetch=globalThis.fetch;
let nspdRequests=0;
try{
  globalThis.fetch=async(url,options)=>{
    if(++nspdRequests===1)return {ok:false};
    assert.equal(options.method,'POST');
    assert.deepEqual(JSON.parse(options.body).categories,[{id:36368}]);
    return {ok:true,json:async()=>({features:[
      {geometry:polygon,properties:{options:{cad_num:'90:12:040401:99',cost_value:1}}},
      {geometry:polygon,properties:{options:{cad_num:cad,cost_value:777}}}
    ]})};
  };
  const result=await logic.getGeometry(cad,{type:'Point',coordinates:[34,44.9]});
  assert.equal(result.cost,777);
  assert.deepEqual(result.g,polygon);
}finally{globalThis.fetch=originalFetch;}

async function callScheduled(auth){
  const req={query:{action:'scheduled'},method:'GET',headers:{authorization:auth}};
  const res={code:200,setHeader(){},status(c){this.code=c;return this},json(d){this.data=d;return this}};
  await handler(req,res);
  return res;
}
process.env.CRON_SECRET='test-cron';
assert.equal((await callScheduled('owner')).code,401);
savedJob={...savedJob,phase:'done',lastScheduledAt:new Date().toISOString()};
assert.equal((await callScheduled('Bearer test-cron')).data.status,'not_due');
savedJob.lastScheduledAt=new Date(Date.now()-4*86400000).toISOString();
geometryFixture.set(cad,{g:polygon,cost:777});
const realNow=Date.now;
let clock=realNow();
try{
  Date.now=()=>clock;
  advanceClock=ms=>{clock+=ms;};
  const completed=await callScheduled('Bearer test-cron');
  assert.equal(completed.code,200);
  assert.equal(completed.data.phase,'done');
  assert.equal(completed.data.report.trigger,'scheduled');
  assert.equal(completed.data.report.enriched,1);
  assert.deepEqual(state.overrides[cad].g,polygon);
  assert.equal(state.overrides[cad].price,888);
  assert.equal(state.overrides[cad].cost,777);
  assert.equal((await callScheduled('Bearer test-cron')).data.status,'not_due');
}finally{Date.now=realNow;}

console.log('PASS team scope, missing cadaster, duplicates, exact NSPD match, resumable import, history, schedule gate and authorization');
