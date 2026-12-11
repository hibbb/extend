# Extend 主网部署指南

本指南对应 `689331b` 的合约。2026 年 12 月 11 日在主网区块 `26604584` 的分叉上，用下方字节码哈希核对了部署产物。ENSv2 和未迁移 ENSv1 名称在六年门槛两侧各成功续费一次，随后两条路径分别用 `0.001 ETH` 完成小额续费。两次小额试转均支付 `1.444333 USDC`，退回约 `0.000007995 ETH`，实际到期日、代币结算和事件一致。此前的 [12 项失败回滚用例](test/launch-results.json) 使用相同合约源码。这个版本适合小范围主网测试，合约尚未经独立安全审计。

## 1. 构建经测试的字节码

在项目根目录运行。需要 Node.js、npm 和 [Foundry Cast](https://getfoundry.sh/introduction/installation)，部署命令已用 Cast `1.7.1` 在本机主网分叉验证。

```sh
npm ci
npm run build:deploy
```

产物位于 `dist/deployment/`。`creation.hex` 用于部署，`standard-input.json` 用于验证源码，`manifest.json` 记录编译器与哈希。构建使用 Solidity `0.8.30+commit.73712a01`、优化器 200 runs、`viaIR: true` 和 `cancun`。下方部署命令会核对创建字节码哈希。

## 2. 准备加密部署账户

用一个专门支付部署 Gas 的 EOA。在本机创建一次加密密钥库，按提示设置密码，并为命令输出的公开地址准备主网 ETH。

```sh
mkdir -p "$HOME/.foundry/keystores"
cast wallet new "$HOME/.foundry/keystores" extend-deployer
```

## 3. 签名并部署

将 `EXTEND_MAINNET_RPC` 改成你使用的以太坊主网 RPC。以下命令先校验链 ID 和创建字节码，再提示输入密钥库密码并广播一笔创建交易。合约没有构造参数，交易发送金额为 `0 ETH`，部署账户只支付网络 Gas。命令广播后立即返回交易哈希，用它查询回执并保存 `contractAddress`。如果回执查询超时，继续用同一哈希查询。[Cast 部署命令](https://getfoundry.sh/reference/cast/send)

```sh
export EXTEND_MAINNET_RPC='https://YOUR_ETHEREUM_MAINNET_RPC'
(
  set -eu
  test "$(cast chain-id --rpc-url "$EXTEND_MAINNET_RPC")" = 1
  creation=$(cat dist/deployment/creation.hex)
  test "$(cast keccak "$creation")" = \
    0x68881f6d7fd40703b1254d8855ba64d3528d77256c16f503ac1b1e46fdb671f3
  cast send --rpc-url "$EXTEND_MAINNET_RPC" --chain 1 \
    --keystore "$HOME/.foundry/keystores/extend-deployer" \
    --value 0 --async --create "$creation"
)

EXTEND_DEPLOY_TX='0x命令返回的交易哈希'
cast receipt "$EXTEND_DEPLOY_TX" --rpc-url "$EXTEND_MAINNET_RPC"
```

## 4. 核对地址并验证源码

确认回执状态成功，把 `EXTEND_ADDRESS` 设为回执中的合约地址。读出的运行时代码哈希应为 `0x21f82aa40944cfd786ba3888a0c6cc2f45769439086272cdc008ee8ebc56f8e9`。

```sh
export EXTEND_ADDRESS='0x你的部署合约地址'
runtime=$(cast code "$EXTEND_ADDRESS" --rpc-url "$EXTEND_MAINNET_RPC")
cast keccak "$runtime"
```

在 Etherscan 打开该地址的 **Verify and Publish**，选 **Solidity (Standard-Json-Input)**、编译器 `v0.8.30+commit.73712a01` 和许可证 MIT。上传 `dist/deployment/standard-input.json`，选择 `contracts/Extend.sol:Extend`，构造参数留空。[Etherscan 源码验证指南](https://info.etherscan.com/how-to-verify-contracts/)

## 5. 主网小额验收

使用已设置目标 `.eth` 二级名称链上反向记录的个人钱包。优先选尚未过期的测试名称，记录试转前的到期日。可以用实际付款地址预模拟以下 `0.001 ETH` 转账，成功时返回 `0x`。模拟通过后，用同一钱包向合约的 `0x` 地址发一笔 `0.001 ETH`，交易数据留空，使用钱包为合约调用估算的 Gas 上限。

```sh
EXTEND_PAYER='0x你的测试付款地址'
cast call "$EXTEND_ADDRESS" --from "$EXTEND_PAYER" \
  --value 0.001ether --rpc-url "$EXTEND_MAINNET_RPC"
```

检查回执状态与 `Renewed`。续费名称和付款地址应与预期一致。`ethSpent + ethRefunded` 应等于转入金额。`usdcPaid` 和 `duration` 应与官方 `NameRenewed` 一致。用名称对应注册表读取的到期日减去转账前到期日，结果应等于 `duration`，且新到期日应等于 `Renewed.newExpiry`。对未迁移 v1，实际到期日以 v1 Base Registrar 为准，官方 v2 预留记录的到期日另含 62 天。

## 6. 启用 ENS 入口

主网小额验收完成并确认具备域名记录管理权限后，在 ENS Explorer 将 `extend.eth` 的 **Ethereum 主网 ETH Address** 设为已验证的合约地址。链上重新解析并确认地址一致后，再通过名称入口做同样的小额试转。2026 年 12 月 11 日的只读主网检查中，`extend.eth` 的 ETH 地址记录返回零地址。[ENS 地址记录说明](https://support.ens.domains/en/articles/16002810-edit-your-name-s-records-ens-explorer)
