import {cadasters,normalizeCad} from './topnlab.mjs';

export function compactCard(card){
 const cads=cadasters(card);
 if(!['house','land'].includes(card.realty_type)){
  const cad=normalizeCad(card.cadastral_num);
  if(cad&&!cads.includes(cad))cads.push(cad);
 }
 return {id:String(card.id),cads,price:Number(card.price),sale:card.action==='sale'&&!(Number(card.basket_id)>0)};
}

export function comparePrices(rows,cards,at,complete=true){
 const byId=new Map(),byCad=new Map(),rowIds=new Map(),rowCads=new Map();
 for(const card of cards){
  byId.set(card.id,card);
  if(card.sale)for(const cad of card.cads){if(!byCad.has(cad))byCad.set(cad,[]);byCad.get(cad).push(card);}
 }
 for(const row of rows){
  const key=String(row.id||''),cad=normalizeCad(row.cad);
  rowIds.set(key,(rowIds.get(key)||0)+1);rowCads.set(cad,(rowCads.get(cad)||0)+1);
 }
 const changes=[],skipped=[];let equal=0,matched=0,errors=0;
 for(const row of rows){
  const id=String(row.id||''),cad=normalizeCad(row.cad),candidates=byCad.get(cad)||[];
  const card=id?byId.get(id):complete&&candidates.length===1?candidates[0]:null;
  let reason;
  if(!cad||rowCads.get(cad)!==1||id&&rowIds.get(id)>1)reason='ambiguous_map';
  else if(!card||!card.sale)reason=id?'missing_or_inactive':'no_unique_cad';
  else if(card.cads.length&&!card.cads.includes(cad)||!id&&rowIds.has(card.id))reason='identity_conflict';
  if(reason){skipped.push({id,cad,reason});continue;}
  matched++;
  if(!Number.isSafeInteger(card.price)||card.price<=0){errors++;skipped.push({id,cad,reason:'invalid_price'});continue;}
  const old=row.price==null||row.price===''?null:Number(row.price);
  if(old===card.price){equal++;continue;}
  const delta=old===null?null:card.price-old;
  changes.push({id:card.id,cad:row.cad,old,price:card.price,delta,percent:old>0?Number((100*delta/old).toFixed(2)):null,at,source:'Topnlab'});
 }
 return {total:rows.length,received:cards.length,matched,equal,updated:changes.length,up:changes.filter(x=>x.delta>0).length,down:changes.filter(x=>x.delta<0).length,errors,unmatched:rows.length-matched,changes,skipped};
}
