import {put} from '@vercel/blob';
import {randomBytes,createHash,scrypt as scryptCallback,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import nodemailer from 'nodemailer';
import {read} from './store.mjs';
const scrypt=promisify(scryptCallback);
const path='accounts/state.json';
export const digest=value=>createHash('sha256').update(value).digest('hex');
const fresh=()=>({users:[],sessions:[],tokens:[],limits:{}});
export async function accounts(){return await read(path)||{data:fresh(),etag:null};}
export async function changeAccounts(update){
 for(let attempt=0;attempt<4;attempt++){
  const {data,etag}=await accounts();
  const result=await update(data);
  try{
   await put(path,JSON.stringify(data),{access:'private',addRandomSuffix:false,allowOverwrite:!!etag,...(etag?{ifMatch:etag}:{}),abortSignal:AbortSignal.timeout(10000)});
   return result;
  }catch(error){if(!/Precondition|already exists/i.test(error.name+' '+error.message)||attempt===3)throw error;}
 }
}
export function cookie(req){
 const match=(req.headers.cookie||'').match(/(?:^|;\s*)kk_session=([a-f0-9]{64})(?:;|$)/);
 return match?.[1];
}
export async function account(req){
 const value=cookie(req);if(!value)return null;
 const {data}=await accounts();
 const session=data.sessions.find(s=>s.hash===digest(value)&&s.expires>Date.now());
 return session?data.users.find(u=>u.id===session.userId&&u.enabled&&u.password)||null:null;
}
export async function hashPassword(password){
 if(typeof password!=='string'||password.length<12||password.length>128)throw Error('Пароль должен содержать от 12 до 128 символов.');
 const salt=randomBytes(16).toString('hex');
 const hash=await scrypt(password,salt,64);
 return salt+':'+hash.toString('hex');
}
export async function checkPassword(password,encoded){
 const [salt,value]=(encoded||'').split(':');
 const hash=await scrypt(String(password),salt||'dummy-account-salt',64);
 return !!value&&Buffer.from(value,'hex').length===hash.length&&timingSafeEqual(hash,Buffer.from(value,'hex'));
}
export function publicUser(u){return {id:u.id,email:u.email,name:u.name,role:u.role,enabled:u.enabled,activated:!!u.password};}
export function issueToken(data,userId){
 const value=randomBytes(32).toString('hex');
 data.tokens=data.tokens.filter(t=>t.userId!==userId&&t.expires>Date.now());
 data.tokens.push({hash:digest(value),userId,expires:Date.now()+3600000});
 return value;
}
export async function sendAccess(email,value){
 if(!process.env.SMTP_HOST||!process.env.MAIL_FROM||!process.env.APP_ORIGIN)throw Error('Отправка писем ещё не настроена.');
 const origin=new URL(process.env.APP_ORIGIN);
 if(origin.protocol!=='https:')throw Error('Для отправки писем нужен HTTPS-адрес приложения.');
 const link=origin.origin+'/account.html#token='+value;
 const transport=nodemailer.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||465),secure:process.env.SMTP_PORT!=='587',auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},connectionTimeout:10000,socketTimeout:15000});
 await transport.sendMail({from:process.env.MAIL_FROM,to:email,subject:'Доступ к карте КадастрКим',text:'Задайте пароль для доступа к карте по ссылке. Она действует один час и может быть использована один раз.\n\n'+link});
}
