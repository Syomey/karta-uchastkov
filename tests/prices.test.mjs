import assert from 'node:assert/strict';
import {comparePrices} from '../lib/price-sync.mjs';
const a='90:12:040904:6918',b='90:12:040904:6919';
const rows=[{id:'1',cad:a,price:200},{id:'2',cad:b,price:200}];
const cards=[{id:'1',cads:[a],sale:true,price:100},{id:'2',cads:[b],sale:true,price:300}];
const calc=(r=rows,c=cards)=>comparePrices(r,c,'test');
assert.deepEqual(calc().changes.map(x=>x.percent),[-50,50]);
// A card of another ID with the same cadastral number is never used.
assert.equal(calc(rows,[cards[0],{...cards[1],id:'3'}]).unmatched,1);
// A row without a Topnlab ID is skipped, even when a card has its cadastral number.
const noId=calc([rows[0],{cad:b,price:200}]);
assert.equal(noId.updated,1);assert.deepEqual(noId.skipped,[{id:'',cad:b,reason:'no_id'}]);
assert.equal(calc(rows,[{...cards[0],price:0}]).errors,1);
assert.equal(calc(rows,[{...cards[0],cads:[b]}]).skipped[0].reason,'identity_conflict');
assert.equal(calc(rows,[{...cards[0],sale:false}]).skipped[0].reason,'missing_or_inactive');
assert.equal(calc([...rows,{id:'1',cad:'90:12:040904:1',price:1}]).skipped.filter(x=>x.reason==='ambiguous_map').length,2);
assert.equal(calc([{...rows[0],price:100}]).updated,0);
console.log('PASS price matching by Topnlab ID and price changes');
