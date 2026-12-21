# Extend

[English](README.md)

向 Extend 发送 ETH，即可为你的以太坊反向记录所指向的 `.eth` 二级名称续费。一笔以太坊主网交易在链上计算续费时长、兑换 ENS 所需的精确 USDC 金额、完成续费并退回剩余 ETH。你需要预先设置链上反向记录，并准备转账及网络手续费所需的 ETH。用户无需授权 USDC。

## 主网试用

- 网络：以太坊主网（链 ID 1）
- ENS 入口：`extend.eth`
- 合约：[`0xBB63e3601cE45C5655e78Edd6F5C3E80a8877533`](https://etherscan.io/address/0xBB63e3601cE45C5655e78Edd6F5C3E80a8877533#code)
- [部署交易](https://etherscan.io/tx/0xb9a074cfa39db1d7ce3b97d3db885067704747c5fdfe9000fa76b266a28896d1)

> [!IMPORTANT]
> 当前合约为主网试用版，尚未经独立安全审计。`extend.eth` 指向的合约地址未永久锁定，转账前请核对收款地址。

### 主网续费示例

两笔转账均为名称 `liubenben.eth` 续费。金额较大的一笔续满六年，并把剩余 ETH 退回付款账户。

| 测试 | 转入 ETH | 新增时长 | ENS 实收 USDC | 退回 ETH | Gas 用量 |
| --- | ---: | --- | ---: | ---: | ---: |
| [小额续费](https://etherscan.io/tx/0x12529c6e32bf2c4392aff917145a4c2c01e0278492c3351a4de46a685420c0dc) | 0.0001 | 6 天 11 小时 3 分 53 秒 | 0.141612 | 0.000001244785625478 | 466,941 |
| [六年上限](https://etherscan.io/tx/0x0ebbc40b9d39b391db6b70ee1ecb6d177a9f79159711be571e04bbff8acf620f) | 0.025 | 六个 365 天 | 27.000071 | 0.006254088743918286 | 447,088 |

两笔交易的 ETH 退款和注册表实际到期日均与 Extend 的 `Renewed` 事件一致。网络手续费另计。ENSv2 和未迁移 ENSv1 均通过了主网分叉完整续费测试。

下图展示了六年续费的资金流向，包括 Extend 如何用 WETH 换取支付 ENS 续费所需的 USDC，以及如何将剩余 ETH 退回付款账户。[在 Etherscan 查看交互式资金流图](https://etherscan.io/flow?s=7212c132c67c61d9173583083d84fea9268a0e9a)。

![liubenben.eth 六年续费资金流向图](assets/extend-six-year-ens-renewal.png)

### 如何试用

1. 检查实际发送 ETH 的账户所设的链上反向记录。该记录须指向一个仍可续费的 `.eth` 二级名称。请选择支持向合约发送空 calldata 转账、也能接收 ETH 退款的钱包。
2. 在以太坊主网上，先确认钱包将 `extend.eth` 解析到上述合约地址。使用实际付款地址和金额模拟一笔小额 ETH 转账，再按钱包给出的合约转账 Gas 估算发送，并预留网络手续费。
3. 转账后查看 `Renewed` 事件，核对名称、新增时长、到期日、支出和退款。交易回滚时，兑换和续费一并撤销，发送者仍需支付网络 Gas。

## 工作原理

- ENS Universal Resolver 负责路由发送者的反向查询，包括默认记录回退。解析器地址和字节码匹配时，Extend 直接读取记录。其他查询或直读调用失败时，使用 Universal Resolver 的完整解析路径。续费目标由反向记录中的 `.eth` 二级名称决定，合约跳过正向地址校验。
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

- [分叉结果](test/fork-results.json) 覆盖两条续费路径在六年预算门槛减 1 wei 和加 1 wei 的情况、以太坊专用与默认反向记录、显式空记录、自定义解析器或字节码变化时的官方回退，以及宽限期边界。测试核对金额、事件、到期日、授权清理和合约余额。六年门槛采用受保护的 Chainlink 换算值。记录的 Gas 覆盖整笔续费交易。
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

执行 `npm run build:deploy`，生成 ABI、创建字节码、Solidity Standard JSON Input 和字节码哈希。执行 `npm run release -- 0.1.0` 准备本地发布包。[发布与部署指南](DEPLOY.md)
