import { createClient, http, type Address } from 'viem';
import { getBlock, getLogs, getTransactionReceipt } from 'viem/actions';
import { mainnet } from 'viem/chains';
import { renewedEvent } from './renewed-event';

declare const __EXTEND_DEPLOYMENT__: {
  chainId: number;
  address: Address;
  deploymentBlock: number;
};

export const deployment = __EXTEND_DEPLOYMENT__;
export const explorer = mainnet.blockExplorers.default.url;
export const limit = 10;

if (deployment.chainId !== mainnet.id) throw new Error('Expected an Ethereum mainnet deployment.');

const chain = createClient({
  chain: mainnet,
  transport: http('https://ethereum-rpc.publicnode.com', { retryCount: 0, timeout: 9000 }),
});

function readLogs(fromBlock: bigint, toBlock: bigint) {
  return getLogs(chain, {
    address: deployment.address,
    event: renewedEvent,
    strict: true,
    fromBlock,
    toBlock,
  });
}

export type Renewal = Awaited<ReturnType<typeof readLogs>>[number];

export const readRenewalBlock = (blockHash: Renewal['blockHash']) => getBlock(chain, { blockHash });
export const readRenewalReceipt = (hash: Renewal['transactionHash']) => getTransactionReceipt(chain, { hash });

export type RenewalFeed = {
  records: Renewal[];
  syncedThrough: bigint;
  nextOlder: bigint;
  pageSize: bigint;
  backfilling: boolean;
};

const startBlock = BigInt(deployment.deploymentBlock);

export function renewalKey(log: Renewal) {
  return `${log.transactionHash}:${log.logIndex}`;
}

function newestFirst(a: Renewal, b: Renewal) {
  if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
  return b.transactionIndex - a.transactionIndex || b.logIndex - a.logIndex;
}

export async function syncRenewals(previous: RenewalFeed | undefined, signal: AbortSignal): Promise<RenewalFeed> {
  const { number: head } = await getBlock(chain, { blockTag: 'safe' });
  if (head === null) throw new Error('No safe block is available.');

  let syncedThrough = previous?.syncedThrough ?? head;
  let nextOlder = previous?.nextOlder ?? head;
  let pageSize = previous?.pageSize ?? 2000n;
  let records = previous?.records ?? [];
  let scanned = false;

  for (let request = 0; request < 8; request++) {
    signal.throwIfAborted();
    const forward = head > syncedThrough;
    if (!forward && (nextOlder < startBlock || records.length >= limit)) break;

    let from = forward ? syncedThrough + 1n : nextOlder - pageSize + 1n;
    let to = forward ? syncedThrough + pageSize : nextOlder;
    if (from < startBlock) from = startBlock;
    if (to > head && forward) to = head;

    try {
      const logs = await readLogs(from, to);
      const byKey = new Map(records.map(log => [renewalKey(log), log]));
      for (const log of logs) {
        if (!log.removed) byKey.set(renewalKey(log), log);
      }
      records = [...byKey.values()].sort(newestFirst).slice(0, limit);
      if (forward) syncedThrough = to;
      else nextOlder = from - 1n;
      scanned = true;
    } catch (error) {
      const rangeLimit = /block range|ranges? (?:of blocks|over)|too many results|response size|query returned more/i;
      if (from === to || !rangeLimit.test(String(error))) throw error;
      pageSize = (to - from + 1n) / 2n;
    }
  }

  if (!previous && head >= startBlock && !scanned) throw new Error('Could not scan the first block range.');
  return { records, syncedThrough, nextOlder, pageSize, backfilling: syncedThrough < head || (records.length < limit && nextOlder >= startBlock) };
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
