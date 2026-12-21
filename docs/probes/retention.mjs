import { rpc, Contract, TransactionBuilder, Networks, Keypair, Account, scValToNative, nativeToScVal, xdr } from '@stellar/stellar-sdk';
const server = new rpc.Server('https://mainnet.sorobanrpc.com');
const PASS = Networks.PUBLIC;
const J = (o)=>JSON.stringify(o,(k,v)=>typeof v==='bigint'?v.toString():v);
function assetOther(sym){ return xdr.ScVal.scvVec([nativeToScVal('Other',{type:'symbol'}), nativeToScVal(sym,{type:'symbol'})]); }
async function call(cid, fn, args=[]) {
  const acct = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(acct,{fee:'1000000',networkPassphrase:PASS})
    .addOperation(new Contract(cid).call(fn,...args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return {err:sim.error.slice(0,120)};
  return {ok:scValToNative(sim.result.retval)};
}
const CEX='CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN';

console.log('--- prices(XLM,N) exact cap ---');
for (const n of [15,20,25,30,35,40,45,48,49]) {
  const r = await call(CEX,'prices',[assetOther('XLM'), nativeToScVal(n,{type:'u32'})]);
  console.log(`  N=${n}: ${r.err? 'ERR '+r.err : (r.ok? r.ok.length+' recs' : 'null')}`);
}

console.log('\n--- price(XLM, t) retention: how far back? ---');
const now = Math.floor(Date.now()/1000);
const res = 300;
const base = Math.floor(now/res)*res;
for (const hoursBack of [0, 1, 3, 6, 12, 18, 23, 24, 25, 30, 36, 48, 72, 168]) {
  const t = base - hoursBack*3600;
  const r = await call(CEX,'price',[assetOther('XLM'), nativeToScVal(t,{type:'u64'})]);
  const got = r.err ? 'ERR '+r.err : (r.ok ? 'price '+r.ok.price.toString() : 'NULL');
  console.log(`  -${String(hoursBack).padStart(3)}h (${new Date(t*1000).toISOString()}): ${got}`);
}
