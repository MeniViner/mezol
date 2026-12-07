import test from "node:test";
import assert from "node:assert/strict";
import {decodeDirectory, priceLine, loadNationalBranch} from "../household/national.js";
import {makeCatalog} from "../household/prices.js";
import {Model} from "../household/model.js";

const key = "test:super|1|9";
const store = decodeDirectory({stores:{
  [key]:["רשת","סניף מזרח","הגליל 2","חיפה",4000,"1","2026-11-27 06:00","1234567890123"],
  "test:super|1|8":["רשת","אתר אונליין","","חיפה",4000,"2","",""]
}})[0];
const empty = {stores:[], products:[], prices:{}};

test("national branch prices use valid retail codes, keep internal codes local and validate weight units", () => {
  const base = {item_name:"מוצר",item_code:"7290004131074",quantity:"1",unit_qty:"יחידות",item_price:7.24,is_weighted:"0"};
  assert.equal(priceLine(base,store)[0],base.item_code);
  assert.equal(priceLine({...base,item_code:"4201"},store)[0],store.gln+"-4201");
  assert.equal(priceLine({...base,is_weighted:"1"},store),null);
  assert.equal(priceLine({...base,is_weighted:"1",unit_qty:"ק״ג"},store)[6],true);
});
test("partial backup keeps verified quotes and excludes old PriceIL changes", async t => {
  const day = new Date().toISOString().slice(0,10);
  t.mock.method(globalThis,"fetch",async url => {
    if (!String(url).endsWith("national-backup.json")) return new Response("",{status:503});
    return Response.json({day,stores:{[key]:{
      "7290004131074":[725,day,"over"],"7290004127329":[625,"2020-01-01","priceil"],
      "7290000048185":[590,day,"priceil"]
    }},products:{"7290004131074":"חלב","7290004127329":"קוטג׳","7290000048185":"גבינה"}});
  });
  const data = await loadNationalBranch(store,true);
  assert.equal(data.partial,true);
  assert.equal(data.changeOnly,true);
  assert.equal(data.rows.length,2);
  const catalog = makeCatalog({stores:[],rows:[]},empty,empty,[],{directory:[store],quotes:new Map([[key,data]])});
  assert.equal(catalog.byId["7290004127329"], undefined);
  const items = {...catalog.byId, "7290004127329":{id:"7290004127329", prices:{}}};
  const plan = Model.options(items,{"7290004131074":2,"7290004127329":1},[store.id]).bestCoverage;
  assert.deepEqual(plan.missing,["7290004127329"]);
  assert.equal(plan.total,1450);
});
test("an unambiguous name from a second retailer resolves to the same package", () => {
  const id = "7290118484332", other = {...store, id:"il-test:other|1|3", key:"test:other|1|3"};
  const snapshots = new Map([[store,"טחינה 500גר מהדורת א"],[other,"טחינה גולמית משומשום אתיופי 500 גרם"]]
    .map(([branch,label]) => [branch.key,{date:"2026-11-27",rows:[[id,label,500,"גרם","",1390,false]]}]));
  const c = makeCatalog({stores:[],rows:[]},empty,empty,[],{directory:[store,other], quotes:snapshots});
  assert.equal(c.find("טחינה גולמית משומשום אתיופי 500 גרם").id,id);
  assert.equal(c.search("אתיופי", [other.id],true)[0].id,id);
});
test("a different price-file sub-chain requires a unique directory match and the same branch name", async t => {
  const stamp = "2026-11-27 06:00";
  let label = "סניף מזרח";
  t.mock.method(globalThis,"fetch",async url => {
    const u = new URL(url, "https://me-zol.web.app");
    if (u.pathname.includes("prices_coverage")) {
      return Response.json({rows:u.searchParams.has("sub_chain_id") ? [] : [
        {chain:"test:super",sub_chain_id:"0",store_id:"9",snapshot_date:"2026-11-27",
          price_file:"PriceFull1234567890123-000-009-20261127-060000.gz",price_file_time:stamp,price_items:1}
      ]});
    }
    if (u.pathname.includes("prices_market")) return Response.json({rows:[
      {chain:"test:super",sub_chain_id:"0",store_id:"9",store_name:label,address:store.address,
        as_of:"2026-11-27",item_code:"7290004131074",item_name:"חלב",item_price:7.25,is_weighted:"0"}
    ],has_more:false});
    return new Response("",{status:503});
  });
  const data = await loadNationalBranch(store,true);
  assert.equal(data.partial,false);
  assert.equal(data.rows[0][5],725);
  label = "סניף מערב";
  // The same merged fallback publication can still provide a limited quote.
  const other = await loadNationalBranch(store,true).catch(() => null);
  assert.ok(other === null || other.partial === true);
});

test("a cold device can price 42 lines from the full branch backup during a primary outage", async t => {
  const {gzipSync} = await import("node:zlib");
  const {createHash} = await import("node:crypto");
  const selected = {...store,key:"test:backup|1|8"};
  const stamp = "2026-11-27 06:15:00", file = "PriceFull1234567890123-001-008-20261127-061500.gz";
  const rows = Array.from({length:42}, (_,i) => [selected.gln+"-"+i,"מוצר "+i,1,"יחידה","",100+i,false]);
  const bytes = gzipSync(JSON.stringify({key:selected.key,gln:selected.gln,stamp,file,rows}));
  const entry = {gln:selected.gln,stamp,file,count:42,source:"retailer",checkedAt:"2026-11-27T07:00:00+02:00",
    sha256:createHash("sha256").update(bytes).digest("hex")};
  let corrupt = false;
  t.mock.method(globalThis,"fetch",async url => {
    if (String(url).endsWith("test-backup/index.json")) return Response.json({stores:{[selected.key]:entry}});
    if (String(url).includes("test-backup/1-8.gz")) return new Response(corrupt ? new Uint8Array([1]) : bytes);
    return new Response("",{status:503});
  });
  const backup = await loadNationalBranch(selected,true);
  assert.equal(backup.fullBackup,true);
  assert.equal(backup.rows.length,42);
  assert.equal(backup.stamp,stamp);
  corrupt = true;
  await assert.rejects(loadNationalBranch(selected,true));
});

test("verified Carrefour fallback replaces a pilot record after an ambiguous legacy outlet ID has been resolved", () => {
  const key="carrefour:carrefour|1|445", gln="7290055700007";
  const branch=decodeDirectory({stores:{[key]:["קרפור","קרפור סיטי לב אשקלון (3210)","שכונת שמשון","אשקלון",7100,"1","",gln]}})[0];
  const pilot={id:200445,name:branch.name,address:branch.address+", אשקלון",city:"אשקלון",chain:"קרפור",unavailable:"unverified"};
  const quotes=new Map([[key,{date:"2026-11-27",fullBackup:true,rows:[["7290004131074","חלב",1,"יחידה","",725,false]]}]]);
  const catalog=makeCatalog({stores:[pilot],rows:[]},empty,empty,[],{directory:[branch],quotes});
  assert.equal(catalog.branches.length,1);
  assert.equal(catalog.branchAliases.get(branch.id),"200445");
  assert.equal(catalog.stores["200445"].fullBackup,true);
  assert.equal(catalog.byId["7290004131074"].prices["200445"],725);
});

test("a saved parent listing resolves to the same Super Yuda shop only for a unique numbered address and city", () => {
  const parent="cerberus:freshmarket|1|300", actual="cerberus:yuda_ho|1|205";
  const row=["סופר יודה","סופר יודה ישעיהו","ישעיהו 1","תל אביב -יפו",5000,"1","",""];
  const file={stores:{[parent]:row,[actual]:[...row.slice(0,6),"2026-11-28 01:00","7290058177776"]}};
  const result=decodeDirectory(file);
  assert.equal(result.length,1);
  const catalogue=makeCatalog({stores:[],rows:[]},empty,empty,[],{directory:result});
  assert.equal(catalogue.branchAliases.get("il-"+parent),"il-"+actual);
  file.stores[parent]=[...row]; file.stores[parent][4]=6600;
  assert.equal(decodeDirectory(file).length,2);
});
