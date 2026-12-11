# Extend

[简体中文](README.zh-CN.md)

Extend renews the second-level `.eth` name in your Ethereum reverse record when you send it ETH. A single Ethereum mainnet transaction calculates the renewal duration, swaps for the exact USDC required by ENS, renews the name, and refunds unused ETH. You need an onchain reverse record and ETH for the transfer and network fee. No user USDC approval is required.

## Mainnet pilot

- Network: Ethereum mainnet (chain ID 1)
- Contract: [`0x8454D09F48b37517A016d5e6c97801A8830EA4a5`](https://etherscan.io/address/0x8454D09F48b37517A016d5e6c97801A8830EA4a5#code)
- [Deployment transaction](https://etherscan.io/tx/0x603e3f17acc34dae59ac2cccc8f2421bc83577a54a4b2f093cace8fa3862f1f5) · [Live renewal](https://etherscan.io/tx/0x921f40dd72ab8372040a42fbdae4ee3391930219fbf12c14d5b787f7b57509b0)
- Initial testing uses the contract address. The `extend.eth` setup and name-based transfer test are pending. The contract has yet to undergo an independent security audit.

The live test sent `0.0001 ETH` to renew `ceshi.eth` on ENSv2 for 566,420 seconds (6 days, 13 hours, 20 minutes, and 20 seconds). The swap spent `0.000098990001265525 ETH`, ENS received `0.143689 USDC`, and the sender received a refund of `0.000001009998734475 ETH`. The transaction used 441,143 gas, costing a separate `0.000019176879709556 ETH` network fee. The internal refund, Extend and ENS events, and the registry expiry were checked against one another. Both ENSv2 and unmigrated ENSv1 have passed full renewals on a mainnet fork. The linked live transaction covers ENSv2.

### How to try it

1. Check the onchain reverse record of the account that will actually send the ETH. It must name a renewable second-level `.eth` name. Use a wallet that can send an empty-calldata transaction to a contract and receive any ETH refund.
2. On Ethereum mainnet, simulate a small ETH transfer to the contract address above using the actual sender and amount. Use your wallet's contract-transfer gas estimate and keep ETH for network fees.
3. After sending, check `Renewed` for the name, added duration, expiry, cost, and refund. A reverted transaction rolls back the renewal and swap, while the sender still pays network gas.

## How it works

- The ENS Universal Resolver routes the sender's reverse lookup, including its default-record fallback. Extend uses that reverse record without checking whether the name's forward address matches the sender. Only second-level `.eth` names are supported.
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

- [Fork results](test/fork-results.json) cover ENSv2 and unmigrated ENSv1 at one wei below and one wei above the six-year budget threshold, default reverse records, and grace-period boundaries. Assertions check amounts, events, expiry, approval cleanup, and contract balances. The six-year threshold uses the protected Chainlink conversion, and reported gas covers the entire renewal transaction.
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

Run `npm run build:deploy` to generate the creation bytecode, Solidity Standard JSON Input, and bytecode hashes. [Deployment guide (Chinese)](DEPLOY.md)
