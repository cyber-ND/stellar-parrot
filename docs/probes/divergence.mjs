import { rpc, Contract, TransactionBuilder, Networks, Keypair, Account, scValToNative, nativeToScVal, xdr, Address } from '@stellar/stellar-sdk';
const server = new rpc.Server('https://mainnet.sorobanrpc.com');
const PASS = Networks.PUBLIC;
function aOther(s){ return xdr.ScVal.scvVec([nativeToScVal('Other',{type:'symbol'}), nativeToScVal(s,{type:'symbol'})]); }
function aStellar(addr){ return xdr.ScVal.scvVec([nativeToScVal('Stellar',{type:'symbol'}), new Address(addr).toScVal()]); }
async function call(cid, fn, args=[]) {
  const acct = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(acct,{fee:'1000000',networkPassphrase:PASS})
    .addOperation(new Contract(cid).call(fn,...args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return {err:sim.error.slice(0,120)};
  return {ok:scValToNative(sim.result.retval)};
}
const CEX='CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN';
const DEX='CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M';
const RED='CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF';
const XLM_SAC='CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const USDC_SAC='CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
const now = Math.floor(Date.now()/1000);
const norm = (p, d) => Number(p) / 10**d;

console.log('XLM/USD across feeds, now =', new Date(now*1000).toISOString(), '\n');
const probes = [
  ['Reflector-CEX (14dp, res 300)', CEX, aOther('XLM'), 14],
  ['Reflector-DEX (14dp, res 300, base USDC)', DEX, aStellar(XLM_SAC), 14],
  ['RedStone     (8dp, res 43200)', RED, aStellar(XLM_SAC), 8],
];
for (const [name, cid, asset, dp] of probes) {
  const r = await call(cid,'lastprice',[asset]);
  if (r.err) { console.log(`${name}: ERR ${r.err}`); continue; }
  if (!r.ok) { console.log(`${name}: NULL (no feed for this asset)`); continue; }
  const ts = Number(r.ok.timestamp);
  console.log(`${name}: $${norm(r.ok.price,dp).toFixed(6)}  ts=${new Date(ts*1000).toISOString()}  age=${((now-ts)/60).toFixed(1)}min`);
}
console.log('\n--- BTC/USD: Reflector CEX vs RedStone ---');
const rs = await call(RED,'assets');
console.log('RedStone assets (first 6):', JSON.stringify(rs.ok?.slice(0,6)));
for (const [name,cid,asset,dp] of [['Reflector-CEX',CEX,aOther('BTC'),14]]) {
  const r = await call(cid,'lastprice',[asset]);
  if(r.ok){ const ts=Number(r.ok.timestamp); console.log(`${name} BTC: $${norm(r.ok.price,dp).toFixed(2)} age=${((now-ts)/60).toFixed(1)}min`);}
}
console.log('\n--- staleness scan: age of lastprice for every Reflector CEX asset ---');
const assets = (await call(CEX,'assets')).ok;
for (const a of assets) {
  const sym = a[1];
  const r = await call(CEX,'lastprice',[aOther(sym)]);
  if (r.ok) { const ts=Number(r.ok.timestamp); console.log(`  ${String(sym).padEnd(6)} $${norm(r.ok.price,14).toFixed(6).padStart(14)}  age=${((now-ts)/60).toFixed(1)}min`); }
  else console.log(`  ${String(sym).padEnd(6)} NULL/ERR`);
}
