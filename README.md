# extend 合约原型

向 `Extend` 发送一笔 calldata 为空的 ETH 转账，为实际发送账户反向记录指定的 `.eth` 二级名称续费。用户须已设置反向记录。合约内完成秒级时长计算、精确输出兑换、官方续费、剩余 ETH 退款与事件记录。

## 实现

- 主网固定依赖，支持已迁移 v2 与未迁移 v1 名称。通过 Universal Resolver 读取反向记录，由官方解析路由处理默认记录回退，不执行名称到付款地址的正向匹配。
- 仅接受一个非空标签加 `.eth`。解析或官方续费不支持的名称回滚。
- Chainlink ETH/USD、USDC/USD 换算保守预算。ETH 喂价时效 2 小时，USDC 25 小时，USDC 参考价限制在 0.98–1.02 美元。
- 暂用 Uniswap v3 WETH/USDC 0.05% 池，最高 ETH 输入为参考价上浮 1%，包含兑换费。上述参数属于原型选择，尚未完成生产参数评估。
- 单笔最多新增 6 × 365 天。锁定已验证的 ENS 定价模型地址，先检查六年报价，预算不足时读取官方原始每秒费率及当前 USDC 比例，逐档通过精确整数公式反算秒数，最后向官方续费入口确认费用。算法及报价均在合约中执行。
- 兑换精确 USDC 费用，余款以 ETH 退给实际发送账户。任一步失败整笔回滚。
- `Renewed` 记录付款人、namehash、名称、续费入口、收到 ETH、实际兑换支出 ETH、退回 ETH、USDC 费用、新增秒数、实际到期日。Gas 独立于 `ethSpent`。
- 未迁移 v1 的事件到期日读取 BaseRegistrar，v2 读取 ETHRegistry。官方续费事件的 v1 到期日指 v2 预留记录，测试单独验证该偏移。
- 宽限期内，预算必须足够让实际到期日回到未来。若可购买的时长不足，合约在兑换前抛出 `InsufficientRenewalDuration`，并带上可购买秒数和所需最少秒数。
- 原型尚未审计。仅在本机分叉部署与执行。

## 主网分叉复现

需要 Node.js 22 和 Anvil 1.7.1。编译器 solc 0.8.30 和 ethers 版本由 package-lock.json 固定。

```sh
npm ci
anvil --fork-url https://gateway.tenderly.co/public/mainnet --fork-block-number 26600427 --chain-id 31337 --host 127.0.0.1 --port 18547 --hardfork osaka --no-rate-limit
```

另一个终端执行。

```sh
npm run test:fork
```

测试检查固定分叉区块、区块哈希和本机链 ID，使用公开的确定性测试钱包并仅在分叉注入余额。测试在部署后准备该钱包的反向名称，随后每次续费只发送一笔空 calldata 的 ETH 交易。用户钱包无需代币授权。样本使用主网现有 nick.eth（v2）和 vitalik.eth（未迁移 v1），仅修改分叉状态。

六年门槛是合约采用的保守参考汇率下，足够支付官方六年 USDC 报价的最小 ETH 数量。各名称分别测试门槛减 1 wei 和加 1 wei，两侧从相同快照、相同时间开始。Gas 为续费交易回执的 gasUsed，包含基础交易费、解析、搜索、兑换、续费、退款和事件，部署及准备反向记录的交易独立计费。

测试断言付款钱包余额减少等于实际 ETH 支出加回执 Gas 费，官方到期日增长等于事件时长，USDC/WETH 转账日志匹配事件，合约的 ETH/WETH/USDC 结余为零。低于门槛时检查再多买一秒即超预算，并确认六年仍超预算。还检查 1 wei 小额与子域名回滚。

默认反向记录测试覆盖仅设置默认记录的 v1/v2 续费、以太坊专属记录优先，以及清空专属记录后返回空名称。宽限期测试在独立快照推进时间，保留历史 Chainlink 价格并为喂价提供当前测试时间戳。测试覆盖两个官方续费入口的不足金额、到期日恰好等于当前时间、足额恢复和宽限期结束，调用轨迹确认预算不足时未换币或续费。四笔 Gas 基准使用原始链上喂价及分叉时的名称状态。

完整通过后写出 test/fork-results.json，包含源码 SHA-256、编译配置、分叉元数据、四笔基准交易和回归结果。最后回滚分叉快照。JSON 内交易哈希属于本机模拟交易。

## 上线前回滚验证

在同一干净分叉上运行 `npm run test:launch`。v2 和未迁移 v1 各先做一笔正常六年续费，再分别验证六种失败。

| 场景 | 测试输入与预期结果 |
| --- | --- |
| 兑换超限 | 本地上调 ETH 参考价 2%，保持真实 Uniswap 池状态和 USDC 输出数量。池子所需 ETH 超过合约授权的上限，路由器回滚，未调用 ENS 续费入口。 |
| USDC 脱锚 | 分别模拟 `0.97999999` 和 `1.02000001` 美元喂价。两侧均在换币前抛出 `BadFeed()`。 |
| 喂价过期 | ETH/USD 和 USDC/USD 分别在允许时效外多 1 秒，均在换币前抛出 `BadFeed()`。 |
| 退款失败 | 付款合约拒收退款。调用轨迹先经过成功兑换和官方续费，随后由 `SettlementFailed()` 回滚整笔交易。 |

每笔失败交易都检查回执状态为失败、没有持久化日志，付款钱包只损失交易 Gas。合约余额和授权、Uniswap 池余额和 `slot0`、v1 实际到期日和 v2 到期记录均恢复到交易前状态。测试以 `anvil_setCode` 仅替换本地分叉的相关喂价，退款测试使用本地付款合约。结果保存为 [test/launch-results.json](test/launch-results.json)。

### 生产参数建议

在 2026 年 11 月 28 日至 12 月 10 日选取的 8 个主网历史区块上，用官方 Uniswap QuoterV2 为 `27.000071`、`540.000031` 和 `2160.000014` USDC 的精确输出询价，并与同区块的 Chainlink 参考价比较。24 个报价所需输入相对参考价的差值向上取整后为 `−2` 至 `+60` bps，包含池费。样本覆盖正常行情的一组快照，无法表征拥堵、急跌或实际脱锚期间的可用性。[采样区块和报价](test/launch-calibration.json) · [Uniswap V3 部署地址](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments)

| 参数 | 建议起点 |
| --- | --- |
| 兑换费用上限 | 保留 `10,100 bps`，即 Chainlink 参考换算值上浮最多 1%，含池费。继续使用当前 `0.05%` 池，报价超限时回滚。 |
| USDC 价格区间 | 保留 `0.98–1.02` 美元硬限制。可在偏离 1% 时发出运维预警，便于检查喂价和池价。 |
| ETH/USD 最大喂价年龄 | 保留 `2 小时`。Chainlink 目录列出的心跳为 `1 小时`，偏差阈值为 `0.5%`。 |
| USDC/USD 最大喂价年龄 | 保留 `25 小时`。Chainlink 目录列出的心跳为 `23 小时`，偏差阈值为 `0.25%`。 |
| 退款 | 保留失败时整笔回滚。钱包或入口可以按实际付款账户和转账金额预模拟，提示拒收 ETH 的合约账户。 |

Chainlink 的价格在达到偏差阈值或心跳到期时更新。上线前应持续观察不同成交额和行情下的报价偏差、喂价年龄和失败率，再评估是否收紧上限。[Chainlink 官方喂价目录](https://reference-data-directory.vercel.app/feeds-mainnet.json) · [Chainlink 喂价更新说明](https://docs.chain.link/data-feeds/overview)

## 时长算法优化与正确性

原二分算法保留在 test/fixtures/Extend.binary.sol，其分叉结果保存为 test/fork-results.before.json。本次合约修改前的分档算法结果保存为 test/fork-results.pre-hardening.json，作为本次 Gas 对比基线。test/gas-comparison.json 同时记录旧二分算法的 Gas，便于查阅历史数据。

已锁定定价模型的每秒原始费率为 R，折扣系数为 f/16（六年以下分别为 11/16、14/16、16/16），USDC 换算比例为 a/b。其准确费用为

```text
Q(d) = ceil(floor(R * d * f / 16) * a / b)
L = floor(B * b / a)
Q(d) <= B  <=>  R * d * f < (L + 1) * 16
d_max = floor(((L + 1) * 16 - 1) / (R * f))
```

其中 B 是 USDC 最小单位的预算。严格不等式中的减一保留了官方先向下、再向上取整的两步规则。代码读取 getBasePrice(label, 1) 得到未转换的 R，避免从已舍入的美元年费反推费率。USDC 比例读取当前 getPaymentTokenRatio，支持该模型内支付比例更新。费率与折扣本身在已锁定模型中不可修改。

合约先用官方六年报价处理封顶路径。预算不足时从最长档开始，将公式结果截到本档终点，若结果低于档起点则检查下一档。首个有效结果即为全局最长时长，最终费用仍以官方续费入口的报价为准。官方更换模型地址后原型会回滚。

`node test/duration.mjs` 在同一主网分叉使用真实官方价格预言机，对原二分算法和新算法做 144 组比较。覆盖三种名称长度费率、Unicode、1 秒、2/3/6 年折扣门槛前后一秒，以及各报价的 -1/0/+1 USDC 最小单位预算。该测试使用报价适配器隔离名称是否已注册的影响，实际完整交易另用 v1/v2 的真实续费入口验证。

完整续费测试还核对 USDC Approval 的 owner 为 Extend、spender 为所选官方续费合约、value 等于费用。用户到 Extend 的 USDC allowance 为零，续费后 Extend 到官方入口的 allowance 也为零。用户发送 ETH，内部兑换所得 USDC 由 Extend 持有，故授权由 Extend 在同一笔交易内执行。

对比顺序如下，每次测试最终都会回滚至原分叉快照。

```sh
npm run test:fork -- test/fixtures/Extend.binary.sol test/fork-results.before.json
node test/duration.mjs
npm run test:fork
node test/compare.mjs
```
