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
export function mailReady(){return ['SMTP_HOST','SMTP_USER','SMTP_PASSWORD','MAIL_FROM','APP_ORIGIN'].every(key=>!!process.env[key]?.trim());}
function mailTransport(){
 if(!mailReady())throw Object.assign(Error('Отправка писем ещё не настроена.'),{code:'MAIL_CONFIG'});
 const port=Number(process.env.SMTP_PORT||465);
 return nodemailer.createTransport({host:process.env.SMTP_HOST,port,secure:port===465,requireTLS:port!==465,auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
}
export function mailError(error){
 console.warn('Account SMTP failed',JSON.stringify({code:String(error.code||'UNKNOWN').slice(0,40),responseCode:Number(error.responseCode)||undefined,command:String(error.command||'').split(' ')[0].slice(0,20)}));
 if(error.code==='MAIL_CONFIG')return 'Не заполнены все настройки почты: SMTP_HOST, SMTP_USER, SMTP_PASSWORD, MAIL_FROM, APP_ORIGIN.';
 if(error.code==='EAUTH'||error.responseCode===535)return 'Яндекс отклонил вход. Проверьте пароль приложения SMTP_PASSWORD и доступ для почтовых программ в Яндексе.';
 if(['ETIMEDOUT','ECONNECTION','ESOCKET','ECONNREFUSED','EDNS'].includes(error.code))return 'Не удалось подключиться к почтовому серверу. Проверьте адрес, порт и повторите попытку.';
 if(error.code==='EENVELOPE')return 'Почтовый сервер отклонил отправителя или получателя. Проверьте адреса и совпадение MAIL_FROM с SMTP_USER.';
 return 'Почтовый сервер не подтвердил отправку. Повторите попытку или проверьте настройки почты.';
}
export async function verifyMail(){
 const transport=mailTransport();
 try{await transport.verify();}finally{transport.close();}
}
export async function sendAccess(email,value,{approved=false}={}){
 const origin=new URL(process.env.APP_ORIGIN);
 if(origin.protocol!=='https:')throw Error('Для отправки писем нужен HTTPS-адрес приложения.');
 const link=origin.origin+'/account.html#token='+value;
 await sendMessage(email,approved?'Заявка одобрена — МакроКарта Участков':'Доступ к карте МакроКарта Участков','Здравствуйте!\n\n'+(approved?'Ваша заявка одобрена — рады приветствовать вас в МакроКарте Участков!\n\n':'')+'Чтобы задать пароль для доступа к карте, перейдите по ссылке ниже. Она действует один час и может быть использована один раз.\n\n'+link);
}
export async function sendTestMail(email){
 await sendMessage(email,'МакроКарта Участков — проверка почты','Это пробное письмо из приложения МакроКарта Участков. Отправка через Яндекс SMTP работает.\n\nПисьмо не меняет пароль и не предоставляет доступ к карте.');
}
async function sendMessage(email,subject,text){
 const transport=mailTransport();
 text+='\n\nНебольшое напоминание: пока для работы с картой необходимо включить VPN. Пожалуйста, подключите его перед входом, чтобы карта и участки загружались корректно. Спасибо за понимание и приятной работы!';
 try{
  const result=await transport.sendMail({from:process.env.MAIL_FROM,to:email,subject,text});
  if(!result.accepted?.some(address=>String(address).toLowerCase()===email.toLowerCase()))throw Object.assign(Error('Recipient not accepted'),{code:'EENVELOPE'});
 }finally{transport.close();}
}
