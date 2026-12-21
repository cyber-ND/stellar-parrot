import { rpc, Contract, TransactionBuilder, Networks, Keypair, Account, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

const RPCS = {
  mainnet: ['https://mainnet.sorobanrpc.com', 'https://soroban-rpc.mainnet.stellar.gateway.fm'],
  testnet: ['https://soroban-testnet.stellar.org'],
};
const PASS = { mainnet: Networks.PUBLIC, testnet: Networks.TESTNET };

async function pickServer(net) {
  for (const u of RPCS[net]) {
    try {
      const s = new rpc.Server(u, { allowHttp: u.startsWith('http://') });
      const h = await s.getHealth();
      if (h.status === 'healthy') return { s, u };
    } catch (e) { /* try next */ }
  }
  return null;
}

async function call(server, net, cid, fn, args = []) {
  const kp = Keypair.random();
  const acct = new Account(kp.publicKey(), '0');
  const c = new Contract(cid);
  const tx = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: PASS[net] })
    .addOperation(c.call(fn, ...args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { err: sim.error.slice(0, 160) };
  if (!sim.result?.retval) return { err: 'no retval' };
  return { ok: scValToNative(sim.result.retval) };
}

const net = process.argv[2] || 'mainnet';
const picked = await pickServer(net);
if (!picked) { console.log('NO RPC for', net); process.exit(1); }
console.log('RPC:', picked.u, '| network:', net);
const server = picked.s;

const CONTRACTS = net === 'mainnet' ? {
  'Reflector-CEX':   'CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN',
  'Reflector-DEX':   'CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M',
  'Reflector-FX':    'CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC',
  'RedStone-SEP40':  'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
} : {
  'Reflector-CEX':   'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63',
  'Reflector-DEX':   'CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP',
  'Reflector-FX':    'CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W',
};

for (const [name, cid] of Object.entries(CONTRACTS)) {
  console.log('\n=== ' + name + ' ' + cid);
  for (const fn of ['decimals', 'resolution', 'base']) {
    const r = await call(server, net, cid, fn);
    console.log('  ' + fn + ':', JSON.stringify(r.ok ?? r.err));
  }
  const a = await call(server, net, cid, 'assets');
  if (a.err) { console.log('  assets: ERR', a.err); continue; }
  const list = a.ok;
  console.log('  assets(' + list.length + '):', JSON.stringify(list).slice(0, 400));
}
