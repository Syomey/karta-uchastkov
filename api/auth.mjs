import {randomBytes} from 'node:crypto';
import {authorized,sameOrigin} from '../lib/store.mjs';
import {accounts,account,changeAccounts,hashPassword,checkPassword,digest,cookie,publicUser,issueToken,sendAccess,sendTestMail,mailReady,verifyMail,mailError} from '../lib/accounts.mjs';
export default async function handler(req,res){
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('X-Robots-Tag','noindex, nofollow');
 const action=req.query.action||'me';
 try{
  if(req.method==='GET'){
   if(action==='owner-login'){
    if(await authorized(req,true)){res.setHeader('Location','/account.html');return res.status(302).end();}
    res.setHeader('WWW-Authenticate','Basic realm="Karta uchastkov", charset="UTF-8"');
    return res.status(401).send('Введите текущий логин и пароль владельца карты.');
   }
   const user=await account(req);
   const owner=user?.role==='owner'||await authorized(req,true);
   if(action==='validate')return res.status(user||owner?200:401).json({ok:!!user||owner});
   if(action==='users'){
    if(!owner)return res.status(403).json({error:'Доступно владельцу.'});
    const {data}=await accounts();return res.json({users:data.users.map(publicUser)});
   }
   if(action==='access-requests'){
    if(!owner)return res.status(403).json({error:'Доступно владельцу.'});
    const {data}=await accounts();return res.json({requests:data.requests||[]});
   }
   return res.json({user:user?publicUser(user):null,owner,mailReady:mailReady()});
  }
  if(req.method!=='POST')return res.status(405).end();
  if(!sameOrigin(req))return res.status(403).json({error:'Нет доступа.'});
  const b=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
  const email=String(b.email||'').trim().toLowerCase();
  const rateKey=digest(action+':'+String(req.headers['x-forwarded-for']||'')+':'+(action==='request-access'?'':email));
  await changeAccounts(data=>{
   const now=Date.now();
   data.limits=Object.fromEntries(Object.entries(data.limits||{}).filter(([,v])=>v.expires>now));
   const limit=data.limits[rateKey]||{count:0,expires:now+900000};
   if(limit.count>=10)throw Error('Слишком много попыток. Повторите через 15 минут.');
   limit.count++;data.limits[rateKey]=limit;
  });
  if(action==='request-access'){
   const name=String(b.name||'').trim(),comment=String(b.comment||'').trim();
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)throw Error('Укажите корректную почту.');
   if(!name||name.length>100||comment.length>500)throw Error('Укажите имя до 100 символов и комментарий до 500 символов.');
   await changeAccounts(d=>{
    if(d.users.some(user=>user.email===email&&user.role==='owner'))throw Error('Для этой почты уже создан аккаунт владельца. Войдите в кабинет или восстановите пароль.');
    d.requests||=[];
    const previous=d.requests.find(item=>item.email===email);
    if(previous?.status==='pending')return;
    if(previous&&Date.now()-Date.parse(previous.decidedAt||previous.createdAt)<86400000)throw Error('Эта заявка уже рассмотрена. Проверьте почту или отправьте новую заявку через сутки.');
    const entry={id:randomBytes(16).toString('hex'),email,name,comment,status:'pending',createdAt:new Date().toISOString()};
    if(previous)Object.assign(previous,entry,{decidedAt:null});else d.requests.push(entry);
   });
   return res.json({ok:true,message:'Спасибо! Заявка сохранена и видна владельцу карты. После одобрения на указанную почту придёт письмо для доступа. Если вы уже подавали заявку, она остаётся в очереди на рассмотрение.'});
  }
  if(action==='login'){
   if(typeof b.password!=='string'||b.password.length>128)throw Error('Проверьте почту и пароль.');
   const {data}=await accounts();const user=data.users.find(u=>u.email===email&&u.enabled);
   if(!await checkPassword(b.password,user?.password))return res.status(401).json({error:'Проверьте почту и пароль.'});
   const value=randomBytes(32).toString('hex');
   await changeAccounts(d=>{
    const current=d.users.find(u=>u.id===user.id&&u.enabled&&u.password===user.password);
    if(!current)throw Error('Доступ изменился. Повторите вход.');
    d.sessions=d.sessions.filter(s=>s.expires>Date.now());
    d.sessions.push({hash:digest(value),userId:user.id,expires:Date.now()+7*86400000});
   });
   res.setHeader('Set-Cookie','kk_session='+value+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800');
   return res.json({ok:true});
  }
  if(action==='logout'){
   await changeAccounts(d=>{d.sessions=d.sessions.filter(s=>s.hash!==digest(cookie(req)||''));});
   res.setHeader('Set-Cookie','kk_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
   return res.json({ok:true});
  }
  if(action==='password'){
   const password=await hashPassword(b.password);
   await changeAccounts(d=>{
    const token=d.tokens.find(t=>t.hash===digest(String(b.token||''))&&t.expires>Date.now());
    const user=token&&d.users.find(u=>u.id===token.userId&&u.enabled);
    if(!user)throw Error('Ссылка истекла или уже использована.');
    user.password=password;
    d.tokens=d.tokens.filter(t=>t.userId!==user.id);
    d.sessions=d.sessions.filter(s=>s.userId!==user.id);
   });return res.json({ok:true});
  }
  if(action==='recover'){
   if(!mailReady())
    return res.status(503).json({error:'Отправка писем ещё не настроена владельцем.'});
   const value=await changeAccounts(d=>{const user=d.users.find(u=>u.email===email&&u.enabled);return user?issueToken(d,user.id):null;});
   if(value)try{await sendAccess(email,value);}catch(error){mailError(error);}
   return res.json({ok:true,message:'Запрос принят. Если доступ выдан, вы получите письмо. Если оно не придёт, проверьте спам или обратитесь к владельцу карты.'});
  }
  if(!await authorized(req,true))return res.status(403).json({error:'Доступно владельцу.'});
  if(action==='review-request'){
   if(!['approve','reject'].includes(b.decision))throw Error('Выберите одобрение или отклонение.');
   const result=await changeAccounts(d=>{
    const entry=(d.requests||[]).find(item=>item.id===b.id);
    if(!entry||entry.status!=='pending')throw Error('Заявка уже рассмотрена или не найдена. Обновите список.');
    if(b.decision==='reject'){entry.status='rejected';entry.decidedAt=new Date().toISOString();return null;}
    let user=d.users.find(item=>item.email===entry.email);
    if(user?.role==='owner')throw Error('Нельзя изменить доступ владельца через заявку.');
    if(!user){user={id:randomBytes(16).toString('hex'),email:entry.email,name:entry.name,role:'agent',enabled:true};d.users.push(user);}
    user.enabled=true;
    entry.status='approved';entry.decidedAt=new Date().toISOString();
    return {email:user.email,value:issueToken(d,user.id)};
   });
   if(!result)return res.json({ok:true,message:'Заявка отклонена. Доступ к карте не предоставлен.'});
   try{await sendAccess(result.email,result.value,{approved:true});return res.json({ok:true,message:'Заявка одобрена. Почтовый сервер принял письмо с подтверждением и ссылкой для установки пароля.'});}
   catch(error){return res.status(503).json({error:'Заявка одобрена, но письмо не отправлено. Повторите отправку из карточки агента. '+mailError(error)});}
  }
  if(action==='mail-check'){
   try{await verifyMail();return res.json({ok:true,message:'Соединение с почтовым сервером и вход подтверждены. Проверка не отправляет письмо и не подтверждает доставку.'});}
   catch(error){return res.status(503).json({error:mailError(error)});}
  }
  if(action==='mail-test'){
   const owner=await account(req);
   if(owner?.role!=='owner')return res.status(403).json({error:'Войдите в личный аккаунт владельца.'});
   try{await sendTestMail(owner.email);return res.json({ok:true,message:'Почтовый сервер принял пробное письмо на '+owner.email+'. Проверьте входящие и спам.'});}
   catch(error){return res.status(503).json({error:mailError(error)});}
  }
  if(action==='invite'){
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)throw Error('Укажите корректную почту.');
   const value=await changeAccounts(d=>{
    let user=d.users.find(u=>u.email===email);
    if(user?.role==='owner')throw Error('Аккаунт владельца уже создан.');
    if(!user){user={id:randomBytes(16).toString('hex'),email,name:String(b.name||'').slice(0,100),role:'agent',enabled:true};d.users.push(user);}
    if(!user.enabled)throw Error('Сначала включите доступ пользователя.');
    return issueToken(d,user.id);
   });
   try{await sendAccess(email,value);return res.json({ok:true,message:'Почтовый сервер принял приглашение. Попросите получателя проверить входящие и спам.'});}
   catch(error){return res.status(503).json({error:'Пользователь сохранён, но приглашение не отправлено. '+mailError(error)});}
  }
  if(action==='access'){
   await changeAccounts(d=>{
    const user=d.users.find(u=>u.id===b.id&&u.role==='agent');if(!user)throw Error('Агент не найден.');
    user.enabled=b.enabled===true;
    d.sessions=d.sessions.filter(s=>s.userId!==user.id);
    d.tokens=d.tokens.filter(t=>t.userId!==user.id);
   });return res.json({ok:true});
  }
  if(action==='bootstrap'){
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('Укажите почту владельца.');
   const password=await hashPassword(b.password);
   await changeAccounts(d=>{
    if(d.users.some(u=>u.role==='owner'))throw Error('Владелец уже зарегистрирован.');
    if(d.users.some(u=>u.email===email))throw Error('Эта почта уже занята.');
    d.users.push({id:randomBytes(16).toString('hex'),email,name:'Владелец',role:'owner',enabled:true,password});
   });return res.json({ok:true});
  }
  return res.status(400).json({error:'Неизвестное действие.'});
 }catch(error){return res.status(400).json({error:/Blob|token:|fetch/i.test(error.message)?'Хранилище временно недоступно.':error.message});}
}
