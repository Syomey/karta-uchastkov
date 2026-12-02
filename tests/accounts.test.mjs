import assert from 'node:assert/strict';
import fs from 'node:fs';
let saved,version=0;
const mails=[];
let mailFailure=null,verifyCalls=0,mailResult=null;
globalThis.accountFixture={
 read:async()=>saved?{data:structuredClone(saved),etag:String(version)}:null,
 put:async(path,body,options)=>{if(options.ifMatch)assert.equal(options.ifMatch,String(version));saved=JSON.parse(body);version++;},
 nodemailer:{createTransport:()=>({sendMail:async m=>{if(mailFailure)throw mailFailure;mails.push(m);return mailResult||{accepted:[m.to]};},verify:async()=>{verifyCalls++;if(mailFailure)throw mailFailure;return true;},close(){}})}
};
const code=fs.readFileSync(new URL('../lib/accounts.mjs',import.meta.url),'utf8')
 .replace(/^import .*nodemailer.*;$/m,'const {nodemailer}=globalThis.accountFixture;')
 .replace(/^import .*\{put\}.*;$/m,'const {put}=globalThis.accountFixture;')
 .replace(/^import .*\{read\}.*;$/m,'const {read}=globalThis.accountFixture;');
const logic=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
globalThis.authFixture={...logic,sameOrigin:req=>!req.headers.origin||req.headers.origin==='https://map.test',authorized:async(req,owner=false)=>{if(req.headers.authorization==='owner')return true;const u=await logic.account(req);return !!u&&(!owner||u.role==='owner');}};
const source=fs.readFileSync(new URL('../api/auth.mjs',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm,'');
const {default:handler}=await import('data:text/javascript;base64,'+Buffer.from("import {randomBytes} from 'node:crypto';\nconst {"+Object.keys(globalThis.authFixture).join(',')+'}=globalThis.authFixture;\n'+source).toString('base64'));
process.env.SMTP_HOST='mail.test';process.env.MAIL_FROM='map@map.test';process.env.APP_ORIGIN='https://map.test';
process.env.SMTP_USER='map@map.test';process.env.SMTP_PASSWORD='fixture-only';
async function call(action,body,headers={}){
 const req={query:{action},method:body?'POST':'GET',body,headers};
 const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(c){this.code=c;return this;},json(data){this.data=data;return this;},end(){},send(){}};
 await handler(req,res);return res;
}
assert.equal((await call('invite',{email:'agent@test.ru'})).code,403);
assert.equal((await call('bootstrap',{email:'owner@test.ru',password:'owner-password-123'},{authorization:'owner'})).code,200);
assert.equal((await call('invite',{email:'agent@test.ru'},{authorization:'owner'})).code,200);
assert.equal(mails.length,1);
const token=mails[0].text.match(/token=([a-f0-9]+)/)[1];
assert.equal((await call('password',{token,password:'agent-password-123'})).code,200);
assert.equal((await call('password',{token,password:'agent-password-456'})).code,400);
assert.equal((await call('login',{email:'agent@test.ru',password:'wrong'})).code,401);
const login=await call('login',{email:'agent@test.ru',password:'agent-password-123'});
assert.equal(login.code,200);assert.match(login.headers['Set-Cookie'],/HttpOnly; Secure; SameSite=Lax/);
const cookie=login.headers['Set-Cookie'].split(';')[0];
assert.equal((await call('validate',null,{cookie})).code,200);
assert.equal((await call('users',null,{cookie})).code,403);
assert.equal((await call('invite',{email:'other@test.ru'},{cookie})).code,403);
const agent=saved.users.find(u=>u.role==='agent');
assert.equal((await call('access',{id:agent.id,enabled:false},{authorization:'owner'})).code,200);
assert.equal((await call('validate',null,{cookie})).code,401);
assert.equal((await call('login',{email:'agent@test.ru',password:'agent-password-123'})).code,401);
assert.equal((await call('access',{id:agent.id,enabled:true},{authorization:'owner'})).code,200);
assert.equal((await call('recover',{email:'agent@test.ru'})).code,200);
const reset=mails.at(-1).text.match(/token=([a-f0-9]+)/)[1];
assert.equal((await call('password',{token:reset,password:'new-password-123'})).code,200);
assert.equal((await call('login',{email:'agent@test.ru',password:'agent-password-123'})).code,401);
assert.equal((await call('login',{email:'agent@test.ru',password:'new-password-123'})).code,200);
assert.equal((await call('logout',{}, {cookie,origin:'https://evil.test'})).code,403);
assert(!JSON.stringify((await call('users',null,{authorization:'owner'})).data).includes('password'));
assert(!saved.users.some(u=>u.password==='new-password-123'));
assert.equal((await call('mail-check',{})).code,403);
assert.equal((await call('mail-check',{}, {cookie})).code,403);
const count=mails.length;
assert.equal((await call('mail-check',{}, {authorization:'owner'})).code,200);
assert.equal(verifyCalls,1);assert.equal(mails.length,count);
delete process.env.SMTP_PASSWORD;
assert.equal((await call('me')).data.mailReady,false);
assert.equal((await call('mail-check',{}, {authorization:'owner'})).code,503);
process.env.SMTP_PASSWORD='fixture-only';
mailFailure=Object.assign(Error('Sensitive SMTP response'),{code:'EAUTH',responseCode:535,command:'AUTH PLAIN sensitive'});
const failure=await call('invite',{email:'failure@test.ru'},{authorization:'owner'});
assert.equal(failure.code,503);assert.match(failure.data.error,/Яндекс отклонил вход/);assert(!failure.data.error.includes('Sensitive'));
assert.equal((await call('recover',{email:'agent@test.ru'})).code,200);
assert.equal((await call('recover',{email:'unknown@test.ru'})).code,200);
mailFailure=null;mailResult={accepted:[],rejected:['failure@test.ru']};
assert.equal((await call('invite',{email:'failure@test.ru'},{authorization:'owner'})).code,503);
mailResult=null;
assert.equal((await call('mail-test',{})).code,403);
const agentLogin=await call('login',{email:'agent@test.ru',password:'new-password-123'});
assert.equal((await call('mail-test',{}, {cookie:agentLogin.headers['Set-Cookie'].split(';')[0]})).code,403);
const ownerLogin=await call('login',{email:'owner@test.ru',password:'owner-password-123'});
const ownerCookie=ownerLogin.headers['Set-Cookie'].split(';')[0];
const tokenCount=saved.tokens.length;
assert.equal((await call('mail-test',{email:'other@test.ru'}, {cookie:ownerCookie})).code,200);
assert.equal(mails.at(-1).to,'owner@test.ru');
assert.equal(mails.at(-1).subject,'МакроКарта Участков — проверка почты');
assert.equal(saved.tokens.length,tokenCount);
console.log('PASS invitation, activation, password hashing, one-time tokens, sessions, role isolation, revocation, recovery and CSRF');
