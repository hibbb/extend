# Extend

[English](README.md)

向 Extend 发送 ETH，即可为你的以太坊反向记录所指向的 `.eth` 二级名称续费。一笔以太坊主网交易在链上计算续费时长、兑换 ENS 所需的精确 USDC 金额、完成续费并退回剩余 ETH。你需要预先设置链上反向记录，并准备转账及网络手续费所需的 ETH。用户无需授权 USDC。

## 主网试用

- 网络：以太坊主网（链 ID 1）
- 合约：[`0x8454D09F48b37517A016d5e6c97801A8830EA4a5`](https://etherscan.io/address/0x8454D09F48b37517A016d5e6c97801A8830EA4a5#code)
- [部署交易](https://etherscan.io/tx/0x603e3f17acc34dae59ac2cccc8f2421bc83577a54a4b2f093cace8fa3862f1f5) · [主网续费交易](https://etherscan.io/tx/0x921f40dd72ab8372040a42fbdae4ee3391930219fbf12c14d5b787f7b57509b0)
- 初期试用请使用合约地址。`extend.eth` 的地址设置和域名转账测试尚待完成。合约尚未经独立安全审计。

主网测试转入 `0.0001 ETH`，为 ENSv2 名称 `ceshi.eth` 续费 566,420 秒（6 天 13 小时 20 分 20 秒）。兑换花费 `0.000098990001265525 ETH`，ENS 收取 `0.143689 USDC`，付款人收到 `0.000001009998734475 ETH` 退款。交易消耗 441,143 Gas，另付 `0.000019176879709556 ETH` 网络手续费。已交叉核对内部退款转账、Extend 和 ENS 事件，以及注册表到期日。ENSv2 和未迁移 ENSv1 均已通过主网分叉完整续费测试。上面链接中的主网实测交易使用 ENSv2。

### 如何试用

1. 检查实际发送 ETH 的账户所设的链上反向记录。该记录须指向一个仍可续费的 `.eth` 二级名称。请选择支持向合约发送空 calldata 转账、也能接收 ETH 退款的钱包。
2. 在以太坊主网上，使用实际付款地址和金额，先模拟向上述合约地址的小额 ETH 转账。采用钱包对合约转账给出的 Gas 估算，并预留网络手续费。
3. 转账后查看 `Renewed` 事件，核对名称、新增时长、到期日、支出和退款。交易回滚时，兑换和续费一并撤销，发送者仍需支付网络 Gas。

## 工作原理

- ENS Universal Resolver 负责路由发送者的反向查询，包括默认记录回退。Extend 使用反向记录，无需校验该名称正向解析的地址是否与发送者一致。仅支持 `.eth` 二级名称。
- 合约选择官方 ENSv2 或未迁移 ENSv1 续费入口，计算预算允许的最长秒数，上限为六个 365 天，并向官方续费入口核对最终报价。宽限期内，买到的时长必须让实际到期日回到未来。时长不足时在兑换前回滚。
- Chainlink ETH/USD 和 USDC/USD 喂价用于计算预算和兑换上限。ETH/USD 最长可用 2 小时，USDC/USD 最长可用 25 小时。USDC 价格允许区间为 0.98–1.02 美元。使用 Uniswap v3 的 WETH/USDC 0.05% 费率池，ETH 输入上限为 Chainlink 参考值上浮 1%，含池费。
- 精确输出兑换只购买续费所需的 USDC。Extend 在同一笔交易中向官方续费入口授权自己的 USDC，并把未使用的 ETH 退给发送者。退款被拒、喂价过期、USDC 价格越界或兑换所需金额超出上限时，整笔交易回滚。
- `Renewed` 记录付款人、namehash、名称、官方续费入口、收到的 ETH、兑换支出的 ETH、退回的 ETH、USDC 续费金额、新增秒数和实际新到期日。Gas 单独计费。未迁移 ENSv1 的实际到期日来自 v1 Base Registrar。官方续费事件使用 v2 预留记录的到期日，其中额外包含 62 天。
- 当前部署没有管理员或升级机制。若任一官方续费入口改用不同的定价预言机，对应路径将回滚，直至部署兼容的新合约。

## 复现测试

使用 Node.js 22 和 Anvil 1.7.1。锁文件固定了 Solidity 0.8.30 和 ethers。先在一个终端运行 Anvil。

```sh
npm ci
anvil --fork-url https://gateway.tenderly.co/public/mainnet --fork-block-number 26600427 --chain-id 31337 --host 127.0.0.1 --port 18547 --hardfork osaka --no-rate-limit
```

在另一终端运行检查。

```sh
npm run test:fork
npm run test:launch
node test/duration.mjs
```

- [分叉结果](test/fork-results.json) 覆盖 ENSv2 和未迁移 ENSv1 的六年预算门槛减 1 wei 和加 1 wei、默认反向记录及宽限期边界。测试核对金额、事件、到期日、授权清理和合约余额。六年门槛采用受保护的 Chainlink 换算值，记录的 Gas 覆盖整笔续费交易。
- [回滚结果](test/launch-results.json) 覆盖两条路径共 12 个失败用例，包括兑换输入超限、USDC 价格区间两侧越界、两种喂价分别过期和退款被拒。测试验证失败交易没有持久化日志，余额、授权、池状态和到期日均回滚。
- [时长验证](test/duration-results.json) 将链上算法与原二分算法对比了 144 组用例，涵盖费率档、Unicode、两年、三年和六年边界。[Gas 对比](test/gas-comparison.json) · [历史兑换报价](test/launch-calibration.json)

分叉测试校验固定区块与链 ID，仅在本机分叉为公开测试账户注入余额，并回滚快照。分叉报告里的交易哈希属于本机模拟。

### 时长计算

在所支持的定价预言机中，设 `R` 为未换算的每秒费率，`f/16` 为所在档的折扣系数，`a/b` 为当前 USDC 换算比例，`B` 为以 USDC 最小单位计的预算。

```text
Q(d) = ceil(floor(R * d * f / 16) * a / b)
L = floor(B * b / a)
Q(d) <= B  <=>  R * d * f < (L + 1) * 16
d_max = floor(((L + 1) * 16 - 1) / (R * f))
```

Extend 先查官方六年报价。低于封顶预算时，从长到短检查折扣档，将候选时长限制在所在档范围内，再向官方续费入口确认价格。公式保留了预言机的两步取整。

## 构建与部署

执行 `npm run build:deploy`，生成创建字节码、Solidity Standard JSON Input 和字节码哈希。[部署指南](DEPLOY.md)
