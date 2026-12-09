// Run directly with Node to measure the private-free, in-process planning kernel.
import { gzipSync } from 'node:zlib';
import { computeBasketPlan } from '../lib/basket-plan.mjs';

const stores = Array.from({length:12},(_,index) => 'store-' + index);
const at = '2026-12-08T08:00:00Z';
const request = {operation:'plan_basket',release_id:'a'.repeat(64),store_ids:stores,regions:['synthetic'],
  max_stops:3,extra_stop_cost_cents:300,lines:Array.from({length:50},(_,index) => ({
    product_id:(index+1).toString(16).padStart(32,'0'),quantity:2,unit:'package'}))};
const data = {schema_version:1,release_id:request.release_id,at,generated_at:at,currency:'ILS',
  lines:request.lines.map((line,index) => ({...line,quantity:'2',stores:Object.fromEntries(stores.map((store,position) => {
    const price = 100 + (index+1)*13*(position+1)%890;
    return [store,{price_status:'listed',quantity_status:'supported',price_cents:price,line_total_cents:2*price,
      freshness:{status:'fresh',source_timestamp:at}}];
  }))}))};
const durations = [];
let plan;
for (let index=0; index<32; index++) {
  const start=performance.now();
  plan=computeBasketPlan(request,data);
  if (index>=2) durations.push(performance.now()-start);
}
durations.sort((a,b)=>a-b);
const json=JSON.stringify(plan);
console.log(JSON.stringify({kind:'synthetic_fixture',node:process.version,arch:process.arch,lines:50,stores:12,maxStops:3,
  warmups:2,measured:durations.length,medianMs:durations[14],p95Ms:durations[28],jsonBytes:Buffer.byteLength(json),gzipBytes:gzipSync(json).length}));
