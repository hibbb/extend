# Extend 主网部署指南

## 对已验证版本打标签

在 `dev` 上工作。版本号以 Git 标签为准。在项目根目录用锁文件安装依赖，再指定版本号预览，示例版本可替换。

```sh
npm ci
npm run release -- 0.1.0
```

预览会重新编译合约，检查两份分叉报告均已通过且与当前源码指纹和编译配置一致。`dist/release/v0.1.0/` 包含创建字节码、ABI、源码验证输入、分叉报告、版本清单和提交摘要。只有运行时代码哈希与已有主网部署一致时，版本清单才会填写该部署地址。工作区有改动时，预览产物的 `workingTree` 为 `true`。

准备正式发布时，先提交项目改动，把 `dev` 推到 `hibbb/dev`。下面的命令将这一提交和对应版本标签原子推送到 `hibbb/main`，当前工作区留在 `dev`。如果远程 `main` 与 `dev` 已分叉，先把远程 `main` 合入 `dev`。推送失败后可用同一版本重试。

```sh
npm run release -- 0.1.0 --publish
```

该命令发布 Git 版本标签。合约部署、站点部署和 GitHub Release 附件分别使用各自的发布流程。

## 部署合约

本指南对应 `5e9d452` 的合约。主网区块 `26600427` 的分叉验证了 ENSv2 和未迁移 ENSv1 在六年门槛两侧的续费、直接读取反向记录和官方解析回退，以及 12 项失败回滚用例。部署后用下方字节码哈希核对了主网合约。合约尚未经独立安全审计，当前用于小范围主网试用。[分叉报告](test/fork-results.json) · [回滚报告](test/launch-results.json) · [部署交易](https://etherscan.io/tx/0xb9a074cfa39db1d7ce3b97d3db885067704747c5fdfe9000fa76b266a28896d1)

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
    0x2609276bde3c01d6eaf1546523aa5ad90b74c603c522e02f26f864ce8b7590f8
  cast send --rpc-url "$EXTEND_MAINNET_RPC" --chain 1 \
    --keystore "$HOME/.foundry/keystores/extend-deployer" \
    --value 0 --async --create "$creation"
)

EXTEND_DEPLOY_TX='0x命令返回的交易哈希'
cast receipt "$EXTEND_DEPLOY_TX" --rpc-url "$EXTEND_MAINNET_RPC"
```

## 4. 核对地址并验证源码

确认回执状态成功，把 `EXTEND_ADDRESS` 设为回执中的合约地址。读出的运行时代码哈希应为 `0x705b3ebd793c292faf514578fdec8754f5fdab42f07c4b367bdf96ea5d05d6ee`。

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

### 已核对的主网示例

两笔转账均为尚未迁移的 ENSv1 名称 `liubenben.eth` 续费。已核对 `Renewed`、内部退款转账和 v1 Base Registrar 的实际到期日。网络手续费另计。

| 测试 | 转入 ETH | 新增时长 | ENS 实收 USDC | 退回 ETH | Gas 用量 |
| --- | ---: | --- | ---: | ---: | ---: |
| [小额续费](https://etherscan.io/tx/0x12529c6e32bf2c4392aff917145a4c2c01e0278492c3351a4de46a685420c0dc) | 0.0001 | 6 天 11 小时 3 分 53 秒 | 0.141612 | 0.000001244785625478 | 466,941 |
| [六年上限](https://etherscan.io/tx/0x0ebbc40b9d39b391db6b70ee1ecb6d177a9f79159711be571e04bbff8acf620f) | 0.025 | 六个 365 天 | 27.000071 | 0.006254088743918286 | 447,088 |

## 6. 启用 ENS 入口

当前 `extend.eth` 已绑定到 `0xBB63e3601cE45C5655e78Edd6F5C3E80a8877533`。在主网区块 `26607383` 核对了正向与反向解析，合约的以太坊主名称为 `extend.eth`。

如果以后更换部署，先完成新合约的小额验收和源码验证，再由域名管理员在 ENS Explorer 将 `extend.eth` 的 **Ethereum 主网 ETH Address** 更新为新合约地址。重新确认正向解析和新合约的主名称，再通过域名入口做同样的小额试转。[ENS 地址记录说明](https://support.ens.domains/en/articles/16002810-edit-your-name-s-records-ens-explorer)
