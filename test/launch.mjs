import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import solc from 'solc';
import {AbiCoder,Contract,ContractFactory,JsonRpcProvider,Wallet,id,parseEther} from 'ethers';

const block = 26600427;
const hash = '0x922499ceb37953d9943b9d56120bb52b9583c09231fc6f4ec0e6ca01ab07d762';
const provider = new JsonRpcProvider('http://127.0.0.1:18547',undefined,{cacheTimeout:-1});
provider.pollingInterval = 100;
const rpc = (method,params=[]) => provider.send(method,params);
const fork = await rpc('anvil_nodeInfo');
assert.equal((await provider.getNetwork()).chainId,31337n);
assert.equal(fork.forkConfig.forkBlockNumber,block);
const anchor = await provider.getBlock(block);
assert.equal(anchor.hash,hash);
assert.equal(await provider.getBlockNumber(),block,'Start a clean loopback Anvil fork');

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const ROUTER = '0xE592427A0AEce92De3Edee1F18E0157C05861564';
const ETH_FEED = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
const USDC_FEED = '0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6';
const REVERSE = '0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb';
const FEE_TIER = 500;
const MAX_INPUT_BPS = 10100n;
const CAP = 6n*365n*86400n;
const SEND = parseEther('10');
const GAS = 3000000;
const selector = signature => id(signature).slice(0,10);
const swapSelector = selector('exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))');
const renewSelector = selector('renew((string,uint64,bytes32),address)');
const toJson = value => JSON.stringify(value,(_,item)=>typeof item==='bigint'?String(item):item,2);

const filename = 'contracts/Extend.sol';
const source = readFileSync(filename,'utf8');
const fixtures = `
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ReverseRegistrar {
    function setName(string calldata name) external;
}

contract FeedFixture {
    int256 private immutable price;
    uint256 private immutable timestamp;

    constructor(int256 price_, uint256 timestamp_) {
        price = price_;
        timestamp = timestamp_;
    }

    function decimals() external pure returns (uint8) { return 8; }
    function latestAnswer() external view returns (int256) { return price; }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, price, timestamp, timestamp, 1);
    }
}

contract RefusingPayer {
    error RefundRejected();

    constructor(address registrar, string memory name) {
        ReverseRegistrar(registrar).setName(name);
    }

    function pay(address target) external payable {
        (bool ok, bytes memory failure) = target.call{value: msg.value}("");
        if (!ok) {
            assembly ("memory-safe") { revert(add(failure, 32), mload(failure)) }
        }
    }

    receive() external payable { revert RefundRejected(); }
}
`;
const settings = {optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'cancun',
  outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}};
const compilation = JSON.parse(solc.compile(JSON.stringify({language:'Solidity',settings,
  sources:{[filename]:{content:source},'LaunchFixtures.sol':{content:fixtures}}})));
for(const error of compilation.errors??[]) assert.notEqual(error.severity,'error',error.formattedMessage);
const wallet = new Wallet(id('extend isolated launch fixture 26600427'),provider);

async function withSnapshot(check) {
  const snapshot = await rpc('evm_snapshot');
  try { return await check(); }
  finally { assert(await rpc('evm_revert',[snapshot])); }
}

try { await withSnapshot(run); } finally { provider.destroy(); }

async function run() {
  assert.equal(await provider.getCode(wallet.address),'0x');
  await rpc('anvil_setBalance',[wallet.address,'0x56bc75e2d63100000']);
  const extend = await deploy(compilation.contracts[filename].Extend,[],anchor.timestamp+1);
  const target = await extend.getAddress();
  const reverse = new Contract(REVERSE,['function setName(string)'],wallet);
  const erc20 = ['function balanceOf(address) view returns(uint256)',
    'function allowance(address,address) view returns(uint256)'];
  const usdc = new Contract(USDC,erc20,provider);
  const weth = new Contract(WETH,erc20,provider);
  const v1Registry = new Contract('0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85',
    ['function nameExpires(uint256) view returns(uint256)'],provider);
  const v2Registry = new Contract('0xf60aba43e1f7f3dab1186ff03b561401c9df85e2',
    ['function getExpiry(uint256) view returns(uint64)'],provider);
  const factory = new Contract('0x1F98431c8aD98523631AE4a59f267346ea31F984',
    ['function getPool(address,address,uint24) view returns(address)'],provider);
  const pool = new Contract(await factory.getPool(WETH,USDC,FEE_TIER),
    ['function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)'],provider);
  const feedFactory = contractFactory(compilation.contracts['LaunchFixtures.sol'].FeedFixture);
  const refusingArtifact = compilation.contracts['LaunchFixtures.sol'].RefusingPayer;
  const [eth,stable] = await Promise.all([readFeed(ETH_FEED),readFeed(USDC_FEED)]);
  const decisions = [
    {version:'v2',label:'nick',renewer:'0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81'},
    {version:'unmigrated-v1',label:'vitalik',renewer:'0x56c447f308f463a01121c41e72b0e7e7557fcb68'},
  ];
  const controls = [];
  const results = [];
  for(const decision of decisions) {
    const {version,label,renewer} = decision;
    const name = label+'.eth';
    const start = (await provider.getBlock('latest')).timestamp;
    const refusing = await deploy(refusingArtifact,[REVERSE,name],start+1);
    const refusingAddress = await refusing.getAddress();
    await setTime(start+2);
    await (await reverse.setName(name)).wait();
    const time = start+3;
    const labelId = id(label);
    const renewal = new Contract(renewer,['function getRenewPrice(string,uint64,address) view returns(uint256)'],provider);
    const amount = await renewal.getRenewPrice(label,CAP,USDC);
    const reference = maxInput(amount,eth.answer,stable.answer,10000n);
    const maxWei = maxInput(amount,eth.answer,stable.answer,MAX_INPUT_BPS);
    assert(SEND>maxWei);

    const state = async () => {
      const values = await Promise.all([
        provider.getBalance(target),provider.getBalance(refusingAddress),
        usdc.balanceOf(target),weth.balanceOf(target),usdc.allowance(target,renewer),weth.allowance(target,ROUTER),
        usdc.balanceOf(pool.target),weth.balanceOf(pool.target),pool.slot0(),
        v1Registry.nameExpires(labelId),v2Registry.getExpiry(labelId),
      ]);
      const [extendETH,payerETH,extendUSDC,extendWETH,ensAllowance,routerAllowance,poolUSDC,poolWETH,
        slot,v1Expiry,v2Expiry] = values;
      return {extendETH,payerETH,extendUSDC,extendWETH,ensAllowance,routerAllowance,poolUSDC,poolWETH,
        poolSlot:Array.from(slot),v1Expiry,v2Expiry};
    };
    const before = await state();
    const actual = await withSnapshot(async () => {
      await setTime(time);
      const tx = await wallet.sendTransaction({to:target,value:SEND,gasLimit:GAS});
      const receipt = await tx.wait();
      assert.equal(receipt.status,1);
      const event = receipt.logs.filter(log=>log.address===target)
        .map(log=>extend.interface.parseLog(log)).find(log=>log?.name==='Renewed').args;
      assert.equal(event.name,name);
      assert.equal(event.duration,CAP);
      assert.equal(event.usdcPaid,amount);
      assert.equal(event.ethSpent+event.ethRefunded,SEND);
      assert(event.ethRefunded>0n && event.ethSpent<=maxWei);
      assert.equal(event.newExpiry,(version==='v2'?before.v2Expiry:before.v1Expiry)+CAP);
      controls.push({name,version,usdcBaseUnits:amount,referenceWei:reference,maxInputWei:maxWei,
        actualInputWei:event.ethSpent,refundWei:event.ethRefunded,tx:receipt.hash});
      return event.ethSpent;
    });

    // Move the reference price, keeping the real pool and swap input size fixed.
    const optimisticEth = eth.answer*102n/100n;
    const tightMax = maxInput(amount,optimisticEth,stable.answer,MAX_INPUT_BPS);
    assert(tightMax<actual,'Swap must need more ETH than the modified input cap');
    const cases = [
      {scenario:'excessive-slippage',feed:ETH_FEED,price:optimisticEth,age:0,
        amountOutUSDC:amount,maxInputWei:tightMax,requiredInputWei:actual},
      {scenario:'usdc-depeg-low',feed:USDC_FEED,price:97999999n,age:0},
      {scenario:'usdc-depeg-high',feed:USDC_FEED,price:102000001n,age:0},
      {scenario:'eth-stale',feed:ETH_FEED,price:eth.answer,age:7201},
      {scenario:'usdc-stale',feed:USDC_FEED,price:stable.answer,age:90001},
      {scenario:'refund-rejected'},
    ];

    for(const test of cases) {
      await withSnapshot(async () => {
        const viaContract = test.scenario==='refund-rejected';
        if (test.feed) {
          const creation = await feedFactory.getDeployTransaction(test.price,time-test.age);
          const runtime = await provider.call(creation);
          assert.notEqual(runtime,'0x');
          await rpc('anvil_setCode',[test.feed,runtime]);
        }
        const payerBefore = await provider.getBalance(wallet.address);
        await setTime(time);
        const tx = viaContract
          ? await refusing.pay(target,{value:SEND,gasLimit:GAS})
          : await wallet.sendTransaction({to:target,value:SEND,gasLimit:GAS});
        const receipt = await expectFailedReceipt(tx);
        assert.equal(receipt.logs.length,0,'Reverted transaction must retain no logs');
        const trace = await rpc('debug_traceTransaction',[tx.hash,{tracer:'callTracer'}]);
        const calls = [...walk(trace)];
        const swap = calls.find(call=>hits(call,ROUTER,swapSelector));
        const renew = calls.find(call=>hits(call,renewer,renewSelector));
        const refund = calls.find(call=>hits(call,refusingAddress,'0x') && BigInt(call.value??0)>0n);
        let reason;
        if (viaContract) {
          assert(swap && !swap.error && renew && !renew.error,'Refund failure must occur after swap and official renewal');
          assert(refund?.error,'Refund recipient must reject the call');
          assert.equal(BigInt(refund.value),SEND-actual);
          assert.equal(refund.output,refusing.interface.encodeErrorResult('RefundRejected'));
          assert.equal(trace.output,extend.interface.encodeErrorResult('SettlementFailed'));
          reason = 'SettlementFailed';
        } else if (test.scenario==='excessive-slippage') {
          assert(swap?.error && !renew,'Swap must fail before official renewal');
          assert.equal(trace.output,swap.output);
          reason = reasonString(swap.output);
          assert(['STF','Too much requested'].includes(reason),reason);
        } else {
          assert(!swap && !renew,'Invalid feed must stop before swapping or renewing');
          assert.equal(trace.output,extend.interface.encodeErrorResult('BadFeed'));
          reason = 'BadFeed';
        }
        const [after,payerAfter] = await Promise.all([state(),provider.getBalance(wallet.address)]);
        assert.deepEqual(after,before,'Pool, registrar, token balances and allowances must roll back');
        assert.equal(payerBefore-payerAfter,receipt.fee,'Only transaction gas may be spent');
        const result = {name,version,...test,reason,swapCalled:!!swap,officialRenewCalled:!!renew,
          gasUsed:receipt.gasUsed,gasFeeWei:receipt.fee,tx:receipt.hash,status:receipt.status,
          logs:receipt.logs.length,stateRolledBack:true};
        results.push(result);
        console.log(`PASS ${version} ${test.scenario} ${reason} (${receipt.gasUsed} gas)`);
      });
    }
  }

  writeFileSync('test/launch-results.json',toJson({forkBlock:block,forkBlockHash:hash,hardfork:fork.hardFork,
    compiler:solc.version(),optimizerRuns:settings.optimizer.runs,viaIR:settings.viaIR,evmVersion:settings.evmVersion,
    sourceSha256:createHash('sha256').update(source).digest('hex'),pool:pool.target,feeTier:FEE_TIER,
    maxInputBps:MAX_INPUT_BPS,feedAtFork:{eth,usdc:stable},controls,results,allPassed:true})+'\n');
}

function contractFactory(artifact) {
  return new ContractFactory(artifact.abi,artifact.evm.bytecode.object,wallet);
}

async function deploy(artifact,args,time) {
  await setTime(time);
  const contract = await contractFactory(artifact).deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

function setTime(time) {
  return rpc('evm_setNextBlockTimestamp',[time]);
}

async function readFeed(address) {
  const feed = new Contract(address,[
    'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)',
  ],provider);
  const [,answer,,updatedAt] = await feed.latestRoundData();
  return {answer,updatedAt};
}

function maxInput(fee,ethPrice,usdcPrice,bps) {
  const denominator = ethPrice*10000n;
  return (fee*usdcPrice*10n**12n*bps+denominator-1n)/denominator;
}

async function expectFailedReceipt(tx) {
  try {
    await tx.wait();
  } catch(error) {
    assert.equal(error.code,'CALL_EXCEPTION');
    assert.equal(error.receipt?.status,0);
    return error.receipt;
  }
  assert.fail('Expected a mined transaction to revert');
}

function* walk(call) {
  yield call;
  for(const nested of call.calls??[]) yield* walk(nested);
}

function hits(call,address,signature) {
  return call.to?.toLowerCase()===address.toLowerCase() && call.input?.slice(0,10)===signature;
}

function reasonString(data) {
  assert.equal(data?.slice(0,10),selector('Error(string)'));
  return AbiCoder.defaultAbiCoder().decode(['string'],'0x'+data.slice(10))[0];
}
