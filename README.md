# Extend

[简体中文](README.zh-CN.md)

Extend renews the second-level `.eth` name in your Ethereum reverse record when you send it ETH. A single Ethereum mainnet transaction calculates the renewal duration, swaps for the exact USDC required by ENS, renews the name, and refunds unused ETH. You need an onchain reverse record and ETH for the transfer and network fee. No user USDC approval is required.

## Mainnet pilot

- Network: Ethereum mainnet (chain ID 1)
- ENS entry point: `extend.eth`
- Contract: [`0xBB63e3601cE45C5655e78Edd6F5C3E80a8877533`](https://etherscan.io/address/0xBB63e3601cE45C5655e78Edd6F5C3E80a8877533#code)
- [Deployment transaction](https://etherscan.io/tx/0xb9a074cfa39db1d7ce3b97d3db885067704747c5fdfe9000fa76b266a28896d1)

> [!IMPORTANT]
> This contract is a mainnet pilot and has not been independently audited. The address that `extend.eth` resolves to is not permanently locked. Verify the recipient address before sending ETH.

### Mainnet renewal examples

Both transfers renewed `liubenben.eth`. The larger transfer covered the full six-year cap and returned the unused ETH.

| Test | ETH sent | Time added | ENS rent (USDC) | ETH refund | Gas used |
| --- | ---: | --- | ---: | ---: | ---: |
| [Small renewal](https://etherscan.io/tx/0x12529c6e32bf2c4392aff917145a4c2c01e0278492c3351a4de46a685420c0dc) | 0.0001 | 6 days, 11 hours, 3 minutes, 53 seconds | 0.141612 | 0.000001244785625478 | 466,941 |
| [Six-year cap](https://etherscan.io/tx/0x0ebbc40b9d39b391db6b70ee1ecb6d177a9f79159711be571e04bbff8acf620f) | 0.025 | Six 365-day years | 27.000071 | 0.006254088743918286 | 447,088 |

The ETH refunds and actual registry expiry matched Extend's `Renewed` event in both transactions. Network fees were paid separately. Both ENSv2 and unmigrated ENSv1 have passed full renewals on a mainnet fork.

The flow for the six-year renewal shows how Extend swapped WETH for the ENS fee in USDC and returned the unused ETH to the sender. [Explore the interactive flow on Etherscan](https://etherscan.io/flow?s=7212c132c67c61d9173583083d84fea9268a0e9a).

![Fund flow for the six-year renewal of liubenben.eth](assets/extend-six-year-ens-renewal.png)

### How to try it

1. Check the onchain reverse record of the account that will actually send the ETH. It must name a renewable second-level `.eth` name. Use a wallet that can send an empty-calldata transaction to a contract and receive any ETH refund.
2. On Ethereum mainnet, confirm your wallet resolves `extend.eth` to the contract address above. Simulate a small ETH transfer to that address using the actual sender and amount, then send it with your wallet's contract-transfer gas estimate. Keep ETH for network fees.
3. After sending, check `Renewed` for the name, added duration, expiry, cost, and refund. A reverted transaction rolls back the renewal and swap, while the sender still pays network gas.

## How it works

- The ENS Universal Resolver routes the sender's reverse lookup, including its default-record fallback. Extend reads recognized resolvers directly when their addresses and bytecode match, and uses the full Universal Resolver path for other lookups or when a direct call fails. The reverse record selects the second-level `.eth` name and the forward address is unchecked.
- The contract selects the official ENSv2 or unmigrated ENSv1 renewal route. It computes the longest affordable duration in seconds, up to six 365-day years, and checks the final quote against the official renewer. During the grace period, the duration must move the actual expiry into the future. An insufficient duration reverts before the swap.
- Chainlink ETH/USD and USDC/USD feeds set the budget and swap limit. ETH/USD may be at most 2 hours old and USDC/USD at most 25 hours old. The accepted USDC price range is USD 0.98–1.02. The Uniswap v3 WETH/USDC pool fee is 0.05%. The maximum ETH input is 1% above the Chainlink reference, including the pool fee.
- The exact-output swap buys the USDC needed for renewal. Extend approves its own USDC for the official renewer in the same transaction and sends unused ETH back to the sender. A rejected refund, stale feed, out-of-range USDC price, or swap above the input limit reverts the transaction.
- `Renewed` records the payer, namehash, name, official renewer, ETH received, ETH spent on the swap, ETH refunded, USDC rent, added seconds, and actual new expiry. Gas is separate. For an unmigrated ENSv1 name, the actual expiry comes from the v1 Base Registrar. The official renewal event reports the v2 reservation expiry, which includes a 62-day offset.
- This deployment has no administrator or upgrade mechanism. If either official renewal route switches away from the supported pricing oracle, that route reverts until a compatible contract is deployed.

## Reproduce the tests

Use Node.js 22 and Anvil 1.7.1. The lockfile pins Solidity 0.8.30 and ethers. Run Anvil in one terminal.

```sh
npm ci
anvil --fork-url https://gateway.tenderly.co/public/mainnet --fork-block-number 26600427 --chain-id 31337 --host 127.0.0.1 --port 18547 --hardfork osaka --no-rate-limit
```

Run the checks in another terminal.

```sh
npm run test:fork
npm run test:launch
node test/duration.mjs
```

- [Fork results](test/fork-results.json) cover both renewal routes at one wei below and above the six-year budget threshold, Ethereum and default reverse records, explicit empty records, official fallback for custom resolvers or changed bytecode, and grace-period boundaries. Assertions check amounts, events, expiry, approval cleanup, and contract balances. The six-year threshold uses the protected Chainlink conversion. Reported gas covers the entire renewal transaction.
- [Rollback results](test/launch-results.json) cover 12 failure cases across both routes, including swap input above the limit, both sides of the USDC price band, each stale feed, and rejected refunds. The tests check that failed transactions leave no persisted logs and roll back balances, approvals, pool state, and expiry.
- [Duration results](test/duration-results.json) compare the onchain solver with the former binary-search implementation across 144 cases. Coverage includes rate tiers, Unicode, and the two-, three-, and six-year boundaries. [Gas comparison](test/gas-comparison.json) · [Historical swap quotes](test/launch-calibration.json)

The fork tests check the fixed block and chain ID, fund a public test fixture locally, and revert the snapshots. Transaction hashes in the fork reports are local simulations.

### Duration calculation

For the supported pricing oracle, let `R` be the raw per-second rate, `f/16` the discount factor for the band, `a/b` the current USDC conversion ratio, and `B` the budget in USDC base units.

```text
Q(d) = ceil(floor(R * d * f / 16) * a / b)
L = floor(B * b / a)
Q(d) <= B  <=>  R * d * f < (L + 1) * 16
d_max = floor(((L + 1) * 16 - 1) / (R * f))
```

Extend checks the official six-year quote first. Below the cap it evaluates the discount bands from longest to shortest, clamps the candidate to the band, and confirms the fee with the official renewer. The formula preserves both of the oracle's rounding steps.

## Build and deployment

Run `npm run build:deploy` to generate the ABI, creation bytecode, Solidity Standard JSON Input, and bytecode hashes. `npm run release -- 0.1.0` prepares a local release bundle. [Release and deployment guide (Chinese)](DEPLOY.md)
