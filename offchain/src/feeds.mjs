// The feed registry and the read path.
//
// Every address here was verified live on 2026-12-21 by simulated reads; the
// decimals and resolution are what the contracts reported, not what the docs
// claimed. See docs/FEEDS.md.

import {
  rpc, Contract, TransactionBuilder, Networks, Keypair, Account,
  scValToNative, nativeToScVal, xdr, Address,
} from '@stellar/stellar-sdk';

export const NORM_DECIMALS = 14;

export const NETWORKS = {
  mainnet: { rpc: 'https://mainnet.sorobanrpc.com', passphrase: Networks.PUBLIC },
  testnet: { rpc: 'https://soroban-testnet.stellar.org', passphrase: Networks.TESTNET },
};

/** Observation source. Learning runs on mainnet, where the feeds carry real traffic. */
export const FEEDS = {
  mainnet: [
    { id: 'reflector-cex', contract: 'CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN',
      decimals: 14, resolution: 300, kind: 'cex', history: true, base: 'USD' },
    { id: 'reflector-dex', contract: 'CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M',
      decimals: 14, resolution: 300, kind: 'dex', history: true, base: 'USDC' },
    { id: 'reflector-fx',  contract: 'CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC',
      decimals: 14, resolution: 300, kind: 'fx', history: true, base: 'USD' },
    { id: 'redstone',      contract: 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
      decimals: 8,  resolution: 43200, kind: 'push', history: false, base: 'USD' },
  ],
  testnet: [
    { id: 'reflector-cex', contract: 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63',
      decimals: 14, resolution: 300, kind: 'cex', history: true, base: 'USD' },
    { id: 'reflector-dex', contract: 'CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP',
      decimals: 14, resolution: 300, kind: 'dex', history: true, base: 'USDC' },
    { id: 'redstone',      contract: 'CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3',
      decimals: 8,  resolution: 43200, kind: 'push', history: false, base: 'USD' },
  ],
};

/** Well-known mainnet Stellar Asset Contract addresses, for feeds keyed by address. */
export const SAC = {
  XLM:  'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
  USDC: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
};

export function assetSymbol(sym) {
  return xdr.ScVal.scvVec([
    nativeToScVal('Other', { type: 'symbol' }),
    nativeToScVal(sym, { type: 'symbol' }),
  ]);
}

export function assetAddress(addr) {
  return xdr.ScVal.scvVec([
    nativeToScVal('Stellar', { type: 'symbol' }),
    new Address(addr).toScVal(),
  ]);
}

export function makeServer(network) {
  return new rpc.Server(NETWORKS[network].rpc);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Public RPC pushes back under load. These are worth waiting out, not failing on. */
function isTransient(err) {
  const code = err?.code ?? err?.response?.data?.code;
  if (code === -32004 || code === -32603) return true;          // queue full, internal
  const msg = String(err?.message ?? err).toLowerCase();
  return msg.includes('queue full') || msg.includes('rate') ||
         msg.includes('timeout') || msg.includes('econnreset') ||
         msg.includes('socket') || msg.includes('502') || msg.includes('503');
}

/**
 * Read-only contract call by simulation. Costs nothing and needs no account,
 * which is why the whole learning loop is free to run.
 *
 * Retries transient RPC pushback with exponential backoff. A backfill makes
 * thousands of calls against a shared public endpoint, so being told to wait
 * is the normal case, not an error.
 */
export async function simulate(server, network, contractId, fn, args = [], attempts = 6) {
  const source = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(source, {
    fee: '1000000',
    networkPassphrase: NETWORKS[network].passphrase,
  })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(30)
    .build();

  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) return { error: sim.error.slice(0, 200) };
      if (!sim.result?.retval) return { error: 'no return value' };
      return { value: scValToNative(sim.result.retval) };
    } catch (err) {
      lastErr = err;
      if (!isTransient(err) || i === attempts - 1) break;
      await sleep(400 * 2 ** i + Math.random() * 200);
    }
  }
  return { error: `rpc: ${String(lastErr?.message ?? lastErr).slice(0, 160)}`, transient: isTransient(lastErr) };
}

/** Scale a feed's native price to NORM_DECIMALS so feeds are comparable. */
export function normalise(price, decimals) {
  const p = BigInt(price);
  if (decimals === NORM_DECIMALS) return p;
  return decimals < NORM_DECIMALS
    ? p * 10n ** BigInt(NORM_DECIMALS - decimals)
    : p / 10n ** BigInt(decimals - NORM_DECIMALS);
}

// Callers must be able to tell "the feed has no price here" from "we could not
// ask". Conflating them turns our own outages into fake feed outages, and the
// learner reads gap statistics to set staleness tolerances.
export const NO_DATA = Object.freeze({ nodata: true });

function unwrap(r) {
  if (r.error) return { failed: true, why: r.error };
  if (!r.value) return NO_DATA;
  return { price: r.value.price.toString(), timestamp: Number(r.value.timestamp) };
}

export async function lastPrice(server, network, feed, asset) {
  return unwrap(await simulate(server, network, feed.contract, 'lastprice', [asset]));
}

export async function priceAt(server, network, feed, asset, timestamp) {
  return unwrap(await simulate(server, network, feed.contract, 'price', [
    asset, nativeToScVal(timestamp, { type: 'u64' }),
  ]));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const network = process.argv[2] || 'mainnet';
  const server = makeServer(network);
  console.log(`feed registry check — ${network}\n`);
  let bad = 0;
  for (const feed of FEEDS[network]) {
    const d = await simulate(server, network, feed.contract, 'decimals');
    const r = await simulate(server, network, feed.contract, 'resolution');
    const a = await simulate(server, network, feed.contract, 'assets');
    const b = await simulate(server, network, feed.contract, 'base');
    const okD = d.value === feed.decimals, okR = r.value === feed.resolution;
    // base() returns ['Other','USD'] or ['Stellar', <address>]; match either form.
    const baseRaw = b.value ? String(b.value[1]) : '';
    const okB = baseRaw === feed.base || baseRaw === SAC[feed.base];
    console.log(
      `${feed.id.padEnd(14)} decimals ${String(d.value ?? d.error).padEnd(5)}${okD ? '✓' : '✗ EXPECTED ' + feed.decimals}` +
      `  resolution ${String(r.value ?? '-').padEnd(7)}${okR ? '✓' : '✗ EXPECTED ' + feed.resolution}` +
      `  base ${feed.base.padEnd(5)}${okB ? '✓' : '✗ GOT ' + baseRaw}` +
      `  assets ${a.value ? a.value.length : a.error}`
    );
    if (!okD || !okR || !okB) bad++;
  }
  // Exit non-zero on mismatch. Printing ✗ and returning 0 made this a no-op
  // anywhere it was actually relied on.
  if (bad) {
    console.log(`\n${bad} feed(s) disagree with the registry`);
    process.exit(1);
  }
  console.log('\nregistry matches every live contract');
}
