import { rpc, Contract, TransactionBuilder, Networks, Keypair, Account, scValToNative, nativeToScVal, xdr } from '@stellar/stellar-sdk';

const server = new rpc.Server('https://mainnet.sorobanrpc.com');
const PASS = Networks.PUBLIC;

function assetOther(sym) {
  return xdr.ScVal.scvVec([ nativeToScVal('Other', {type:'symbol'}), nativeToScVal(sym, {type:'symbol'}) ]);
}
async function call(cid, fn, args = []) {
  const kp = Keypair.random();
  const acct = new Account(kp.publicKey(), '0');
  const c = new Contract(cid);
  const tx = new TransactionBuilder(acct, { fee: '1000000', networkPassphrase: PASS })
    .addOperation(c.call(fn, ...args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { err: sim.error.slice(0,200) };
  return { ok: scValToNative(sim.result.retval) };
}

const CEX = 'CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN';
const RED = 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF';

console.log('--- Reflector CEX lastprice(XLM) ---');
let r = await call(CEX, 'lastprice', [assetOther('XLM')]);
console.log(JSON.stringify(r.ok ?? r.err, (k,v)=>typeof v==="bigint"?v.toString():v));
const now = Math.floor(Date.now()/1000);
console.log('now(s)=', now);

console.log('\n--- Reflector CEX prices(XLM, N) retention probe ---');
for (const n of [1, 10, 50, 100, 200, 500, 1000]) {
  const res = await call(CEX, 'prices', [assetOther('XLM'), nativeToScVal(n, {type:'u32'})]);
  if (res.err) { console.log(`  N=${n}: ERR ${res.err}`); continue; }
  const arr = res.ok;
  if (!arr) { console.log(`  N=${n}: null`); continue; }
  const ts = arr.map(p => Number(p.timestamp));
  const span = (Math.max(...ts) - Math.min(...ts));
  console.log(`  N=${n}: got ${arr.length} records, span ${ (span/3600).toFixed(2) }h, oldest ${new Date(Math.min(...ts)*1000).toISOString()}, newest ${new Date(Math.max(...ts)*1000).toISOString()}`);
}

console.log('\n--- RedStone prices(XLM-ish) ---');
const rs = await call(RED, 'assets');
const a0 = rs.ok ? rs.ok : null;
console.log('redstone first asset:', JSON.stringify(a0 && a0[1], (k,v)=>typeof v==="bigint"?v.toString():v));
