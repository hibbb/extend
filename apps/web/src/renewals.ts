import { createClient, decodeEventLog, http, isHash, isHex, toEventSelector, type Address, type Hash, type Hex } from 'viem';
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

const logsUrl = `https://eth.blockscout.com/api/v2/addresses/${deployment.address}/logs`;
const renewedTopic = toEventSelector(renewedEvent);
const contract = deployment.address.toLowerCase();

type IndexedLog = {
  address: { hash: string };
  index: number;
  block_number: number;
  block_hash: Hash;
  block_timestamp?: string;
  transaction_hash: Hash;
  topics: [Hex, ...Hex[]];
  data: Hex;
};

type LogPage = {
  items: IndexedLog[];
  next_page_params: { block_number: number; index: number; items_count?: number } | null;
};

function decodeRenewal(log: IndexedLog) {
  if (typeof log?.address?.hash !== 'string' || !Array.isArray(log.topics)) {
    throw new Error('Invalid event log from Blockscout');
  }
  if (log.address.hash.toLowerCase() !== contract || log.topics[0]?.toLowerCase() !== renewedTopic) return;
  if (!Number.isSafeInteger(log.block_number) || !Number.isSafeInteger(log.index) || log.index < 0
    || !isHash(log.block_hash) || !isHash(log.transaction_hash) || !isHex(log.data)) {
    throw new Error('Invalid Extend log from Blockscout');
  }
  if (log.block_number < deployment.deploymentBlock) return;

  const { args } = decodeEventLog({ abi: [renewedEvent], data: log.data, topics: log.topics, strict: true });
  const timestamp = Date.parse(log.block_timestamp ?? '');
  return {
    args,
    blockHash: log.block_hash,
    blockNumber: log.block_number,
    logIndex: log.index,
    timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
    transactionHash: log.transaction_hash,
  };
}

export type Renewal = NonNullable<ReturnType<typeof decodeRenewal>>;

export function renewalKey(log: Renewal) {
  return `${log.blockHash}:${log.logIndex}`;
}

export async function readRenewalReceipt({ transactionHash, blockHash }: Renewal) {
  const receipt = await getTransactionReceipt(chain, { hash: transactionHash });
  if (receipt.blockHash.toLowerCase() !== blockHash.toLowerCase()) {
    throw new Error('Receipt block has changed');
  }
  return receipt;
}

export async function readRenewals(signal: AbortSignal): Promise<Renewal[]> {
  const url = new URL(logsUrl);
  url.searchParams.set('topic', renewedTopic);
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
  const records = new Map<string, Renewal>();
  const usedCursors = new Set<string>();

  while (records.size < limit) {
    const response = await fetch(url, { cache: 'no-cache', signal: requestSignal });
    if (!response.ok) throw new Error(`Blockscout returned HTTP ${response.status}`);
    const page = await response.json() as LogPage;
    if (!Array.isArray(page?.items)) throw new Error('Invalid log page from Blockscout');

    for (const item of page.items) {
      const log = decodeRenewal(item);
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

  return [...records.values()]
    .sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex)
    .slice(0, limit);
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
