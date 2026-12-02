const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM,VirtualConsole}=require('jsdom');
const users=[
 {id:'owner',role:'owner',name:'Владелец',email:'owner@test.ru',enabled:true,activated:true},
 {id:'active',role:'agent',name:'Анна',email:'anna@test.ru',enabled:true,activated:true},
 {id:'pending',role:'agent',name:'Борис',email:'boris@test.ru',enabled:true,activated:false},
 {id:'disabled',role:'agent',name:'Вера',email:'vera@test.ru',enabled:false,activated:true}
];
const calls=[],errors=[];
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));
async function main(){
 const virtualConsole=new VirtualConsole();virtualConsole.on('jsdomError',error=>errors.push(error));
 const dom=new JSDOM(fs.readFileSync('account.html','utf8'),{url:'https://map.test/account.html',runScripts:'dangerously',virtualConsole,beforeParse(window){
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  window.HTMLDialogElement.prototype.close=function(value){this.open=false;this.returnValue=value;this.dispatchEvent(new window.Event('close'));};
  window.fetch=async(url,options={})=>{
   const action=new URL(url,'https://map.test').searchParams.get('action');const body=options.body?JSON.parse(options.body):null;calls.push({action,body});
   let result={ok:true};
   if(action==='me')result={owner:true,mailReady:true,user:users[0]};
   if(action==='users')result={users:structuredClone(users)};
   if(action==='access')users.find(user=>user.id===body.id).enabled=body.enabled;
   if(action==='invite'){
    users.push({id:'failed',role:'agent',name:body.name,email:body.email,enabled:true,activated:false});
    return {ok:false,json:async()=>({error:'Пользователь сохранён, но приглашение не отправлено.'})};
   }
   return {ok:true,json:async()=>result};
  };
 }});
 try{
  await settle();const {document,Event}=dom.window;const get=id=>document.getElementById(id);
  const cards=()=>[...document.querySelectorAll('.user-card')];
  assert.equal(cards().length,3);assert.equal(get('owner').hidden,false);
  assert.match(get('userCount').textContent,/3 из 3/);
  document.querySelector('[data-filter="pending"]').click();assert.equal(cards().length,1);assert.match(cards()[0].textContent,/Борис/);
  get('userSearch').value=' ANNA@TEST.RU ';get('userSearch').dispatchEvent(new Event('input'));assert.equal(cards().length,0);
  document.querySelector('[data-filter="all"]').click();assert.equal(cards().length,1);assert.match(cards()[0].textContent,/Анна/);
  get('clearUsers').click();assert.equal(cards().length,3);
  const anna=()=>cards().find(card=>card.textContent.includes('anna@test.ru'));
  anna().querySelector('.danger').click();assert.equal(get('accessDialog').open,true);assert.equal(calls.filter(call=>call.action==='access').length,0);
  get('accessDialog').close('cancel');await settle();assert.equal(users[1].enabled,true);
  anna().querySelector('.danger').click();get('accessDialog').close('confirm');await settle();assert.equal(users[1].enabled,false);assert.match(anna().textContent,/Доступ отключён/);
  // Opening again must clear a previous confirmation so Escape cannot reuse it.
  const boris=cards().find(card=>card.textContent.includes('boris@test.ru'));
  boris.querySelector('.danger').click();assert.equal(get('accessDialog').returnValue,'cancel');get('accessDialog').dispatchEvent(new Event('close'));await settle();assert.equal(users[2].enabled,true);
  anna().querySelector('button').click();await settle();assert.equal(users[1].enabled,true);
  const form=document.querySelector('[data-action="invite"]');form.elements.name.value='Новый агент';form.elements.email.value='new@test.ru';form.dispatchEvent(new Event('submit',{cancelable:true}));await settle();
  assert(cards().some(card=>card.textContent.includes('new@test.ru')));assert.match(get('status').textContent,/не отправлено/);
  assert.equal(errors.length,0,String(errors));
  console.log('PASS user search, combined status filters, counts, access confirmation/cancellation, enable and failed-invite visibility');
 }finally{dom.window.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
