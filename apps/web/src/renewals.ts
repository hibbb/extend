import { createClient, formatEther, decodeEventLog, http, isHash, isHex, toEventSelector, type Address, type Hash, type Hex } from 'viem';
import { getTransactionReceipt } from 'viem/actions';
import { mainnet } from 'viem/chains';
import deployment from '../../../deployments/mainnet.json' with { type: 'json' };
import { renewedEvent } from './renewed-event.ts';

export { deployment };
export const explorer = mainnet.blockExplorers.default.url;
export const limit = 10;

if (deployment.chainId !== mainnet.id) throw new Error('Expected an Ethereum mainnet deployment.');

const chain = createClient({
  chain: mainnet,
  transport: http('https://ethereum-rpc.publicnode.com', { retryCount: 0, timeout: 9000 }),
});

const routescanUrl = `https://api.routescan.io/v2/network/mainnet/evm/${deployment.chainId}/etherscan/api`;
const blockscoutUrl = `https://eth.blockscout.com/api/v2/addresses/${deployment.address}/logs`;
const renewedTopic = toEventSelector(renewedEvent);
const contract = deployment.address.toLowerCase();

type EventData = {
  topics: [Hex, ...Hex[]];
  data: Hex;
};

type BlockscoutLog = EventData & {
  address: { hash: string };
  index: number;
  block_number: number;
  block_hash: Hash;
  block_timestamp?: string;
  transaction_hash: Hash;
};

type BlockscoutPage = {
  items: BlockscoutLog[];
  next_page_params: { block_number: number; index: number; items_count?: number } | null;
};

type RoutescanLog = EventData & {
  address: string;
  logIndex: string;
  blockNumber: string;
  blockHash: Hash;
  timeStamp: string;
  transactionHash: Hash;
};

type RenewalLog = EventData & {
  address: string;
  logIndex: number;
  blockNumber: number;
  blockHash: Hash;
  timestamp: number;
  transactionHash: Hash;
};

function decodeRenewal({ address, logIndex, blockNumber, blockHash, timestamp, transactionHash, topics, data }: RenewalLog) {
  if (typeof address !== 'string' || !Array.isArray(topics)) throw new Error('Invalid log from event index');
  if (address.toLowerCase() !== contract || topics[0]?.toLowerCase() !== renewedTopic) return;
  if (!Number.isSafeInteger(blockNumber) || !Number.isSafeInteger(logIndex) || logIndex < 0
    || !isHash(blockHash) || !isHash(transactionHash) || !isHex(data)) {
    throw new Error('Invalid Extend log from event index');
  }
  if (blockNumber < deployment.deploymentBlock) return;

  const { args } = decodeEventLog({ abi: [renewedEvent], data, topics, strict: true });
  return {
    args,
    blockHash,
    blockNumber,
    logIndex,
    timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
    transactionHash,
  };
}

export type Renewal = NonNullable<ReturnType<typeof decodeRenewal>>;

export function renewalKey(log: Renewal) {
  return `${log.blockHash}:${log.logIndex}`;
}

// Round in wei so even a one-wei refund remains visible.
export function compactEther(wei: bigint) {
  const step = 10n ** BigInt(Math.max(0, wei.toString().length - 4));
  const rounded = (wei + step / 2n) / step * step;
  const value = formatEther(rounded);
  const tiny = /^0\.(0{3,})([1-9]\d*)$/.exec(value);
  if (tiny) return { zeros: tiny[1].length, digits: tiny[2] };
  if (value.length <= 9) return value;
  const digits = rounded.toString();
  const tail = digits.slice(1, 4).replace(/0+$/, '');
  return digits[0] + (tail ? '.' + tail : '') + 'e' + (digits.length - 19);
}

export async function readRenewalReceipt({ transactionHash, blockHash }: Pick<Renewal, 'transactionHash' | 'blockHash'>) {
  const hash = transactionHash.toLowerCase();
  const block = blockHash.toLowerCase();
  try {
    const receipt = await getTransactionReceipt(chain, { hash: transactionHash });
    if (receipt.transactionHash.toLowerCase() === hash && receipt.blockHash.toLowerCase() === block
      && receipt.status === 'success' && receipt.gasUsed > 0n && receipt.effectiveGasPrice > 0n) return receipt;
  } catch {
    // PublicNode can return null for an already indexed transaction.
  }

  const url = new URL(routescanUrl);
  url.search = new URLSearchParams({ module: 'proxy', action: 'eth_getTransactionReceipt', txhash: hash }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw new Error('Routescan receipt request failed');
  const { result } = await response.json();
  if (result?.transactionHash?.toLowerCase() !== hash || result.blockHash?.toLowerCase() !== block
    || result.status !== '0x1' || !isHex(result.gasUsed) || !isHex(result.effectiveGasPrice)) {
    throw new Error('Invalid Routescan receipt');
  }
  const gasUsed = BigInt(result.gasUsed);
  const effectiveGasPrice = BigInt(result.effectiveGasPrice);
  if (gasUsed <= 0n || effectiveGasPrice <= 0n) throw new Error('Invalid gas data');
  return { gasUsed, effectiveGasPrice };
}

function newestRenewals(records: Map<string, Renewal>) {
  return [...records.values()]
    .sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex)
    .slice(0, limit);
}

function indexedQuantity(value: string) {
  return typeof value === 'string' && /^(?:0x[\da-f]+|\d+)$/i.test(value) ? Number(value) : NaN;
}

async function readRoutescan(signal: AbortSignal) {
  const url = new URL(routescanUrl);
  const pageSize = 1000;
  url.search = new URLSearchParams({
    module: 'logs',
    action: 'getLogs',
    address: deployment.address,
    topic0: renewedTopic,
    fromBlock: String(deployment.deploymentBlock),
    toBlock: 'latest',
    offset: String(pageSize),
  }).toString();
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
  const records = new Map<string, Renewal>();
  const seenPages = new Set<string>();

  // This endpoint returns oldest first. Read through the last page before taking the latest ten.
  for (let page = 1; ; page++) {
    url.searchParams.set('page', String(page));
    const response = await fetch(url, { cache: 'no-cache', signal: requestSignal });
    if (!response.ok) throw new Error(`Routescan returned HTTP ${response.status}`);
    const body = await response.json() as { status?: string; result?: RoutescanLog[] };
    if (body?.status !== '1' || !Array.isArray(body.result)) throw new Error('Invalid log response from Routescan');

    for (const item of body.result) {
      const log = decodeRenewal({
        ...item,
        logIndex: indexedQuantity(item.logIndex),
        blockNumber: indexedQuantity(item.blockNumber),
        timestamp: indexedQuantity(item.timeStamp) * 1000,
      });
      if (log) records.set(renewalKey(log), log);
    }

    if (body.result.length < pageSize) return newestRenewals(records);
    const last = body.result[body.result.length - 1];
    const pageKey = `${last.blockHash}:${last.logIndex}`;
    if (seenPages.has(pageKey)) throw new Error('Repeated log page from Routescan');
    seenPages.add(pageKey);
  }
}

async function readBlockscout(signal: AbortSignal) {
  const url = new URL(blockscoutUrl);
  url.searchParams.set('topic', renewedTopic);
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
  const records = new Map<string, Renewal>();
  const usedCursors = new Set<string>();

  while (records.size < limit) {
    const response = await fetch(url, { cache: 'no-cache', signal: requestSignal });
    if (!response.ok) throw new Error(`Blockscout returned HTTP ${response.status}`);
    const page = await response.json() as BlockscoutPage;
    if (!Array.isArray(page?.items)) throw new Error('Invalid log page from Blockscout');

    for (const item of page.items) {
      const log = decodeRenewal({
        address: item.address?.hash,
        logIndex: item.index,
        blockNumber: item.block_number,
        blockHash: item.block_hash,
        timestamp: Date.parse(item.block_timestamp ?? ''),
        transactionHash: item.transaction_hash,
        topics: item.topics,
        data: item.data,
      });
      if (log) records.set(renewalKey(log), log);
    }

    const cursor = page.next_page_params;
    if (records.size >= limit || cursor === null) break;
    if (!cursor || !Number.isSafeInteger(cursor.block_number) || !Number.isSafeInteger(cursor.index)) {
      throw new Error('Invalid log cursor from Blockscout');
    }
    const key = `${cursor.block_number}:${cursor.index}`;
    if (usedCursors.has(key)) throw new Error('Repeated log cursor from Blockscout');
    usedCursors.add(key);
    url.searchParams.set('block_number', String(cursor.block_number));
    url.searchParams.set('index', String(cursor.index));
    if (Number.isSafeInteger(cursor.items_count)) url.searchParams.set('items_count', String(cursor.items_count));
    else url.searchParams.delete('items_count');
  }

  return newestRenewals(records);
}

export async function readRenewals(signal: AbortSignal): Promise<Renewal[]> {
  try {
    return await readRoutescan(signal);
  } catch (error) {
    signal.throwIfAborted();
    try {
      return await readBlockscout(signal);
    } catch (fallbackError) {
      signal.throwIfAborted();
      throw new AggregateError([error, fallbackError], 'Both extension event indexes failed');
    }
  }
}

export function renewalPath(renewer: Address) {
  switch (renewer.toLowerCase()) {
    case '0xd6d8369e55c94ae8afa714e6cf7ab5be54d5cc81':
      return 'ENSv2';
    case '0x56c447f308f463a01121c41e72b0e7e7557fcb68':
      return 'Unmigrated ENSv1';
    default:
      return 'Other ENS contract';
  }
}
