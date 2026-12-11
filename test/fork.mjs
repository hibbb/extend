import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import solc from 'solc';
import {Contract, ContractFactory, JsonRpcProvider, Interface, Wallet, ZeroAddress, dnsEncode, id, namehash, parseEther, formatEther, formatUnits, toQuantity} from 'ethers';

// The grace tests move time forward on the fork while keeping the historical prices.
const fixedFeed = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
contract FixedFeed {
    int256 private immutable answer;
    constructor(int256 answer_) { answer = answer_; }
    function decimals() external pure returns (uint8) { return 8; }
    function latestAnswer() external view returns (int256) { return answer; } // Used by the legacy controller.
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, block.timestamp, block.timestamp, 1);
    }
}`;

// The direct getter and the extended resolver deliberately return different records.
const customReverse = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
contract CustomReverse {
    function supportsInterface(bytes4 selector) external pure returns (bool) {
        return selector == 0x01ffc9a7 || selector == 0x9061b923 || selector == 0x582de3e7;
    }
    function supportsFeature(bytes4) external pure returns (bool) {
        return false;
    }
    function name(bytes32) external pure returns (string memory) {
        return "nick.eth";
    }
    function resolve(bytes calldata, bytes calldata query) external pure returns (bytes memory) {
        require(bytes4(query) == this.name.selector);
        return abi.encode("vitalik.eth");
    }
}`;

// Public deterministic fixture wallet, funded only on a loopback Anvil fork.
const provider = new JsonRpcProvider('http://127.0.0.1:18547', undefined, {cacheTimeout:-1});
const rpc = (method, params = []) => provider.send(method, params);
const block = 26600427;
const hash = '0x922499ceb37953d9943b9d56120bb52b9583c09231fc6f4ec0e6ca01ab07d762';
const meta = await rpc('anvil_nodeInfo');
assert.equal((await provider.getNetwork()).chainId, 31337n);
assert.equal(meta.forkConfig.forkBlockNumber, block);
assert.equal((await provider.getBlock(block)).hash, hash);
assert.equal(await provider.getBlockNumber(),block,'Start a clean fork');
const root = await rpc('evm_snapshot');
try { await run(); } finally { await rpc('evm_revert',[root]); provider.destroy(); }

async function run() {
  const results = [];
  const primaryNameOnly = process.argv[2] === '--primary-name';
  const filename = primaryNameOnly ? 'contracts/Extend.sol' : (process.argv[2] ?? 'contracts/Extend.sol');
  const outputFile = process.argv[3] ?? 'test/fork-results.json';
  const runRegressions = filename === 'contracts/Extend.sol' && !primaryNameOnly;
  const sources = {[filename]:{content:readFileSync(filename,'utf8')}};
  if (runRegressions) {
    sources['FixedFeed.sol'] = {content:fixedFeed};
    sources['CustomReverse.sol'] = {content:customReverse};
  }
  const input = {language:'Solidity', sources,
    settings:{optimizer:{enabled:true,runs:200}, viaIR:true, evmVersion:'cancun',
      outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}};
  const compilation = JSON.parse(solc.compile(JSON.stringify(input)));
  for (const error of compilation.errors ?? []) assert.notEqual(error.severity,'error',error.formattedMessage);
  const artifact = compilation.contracts[filename].Extend;
  const signer = new Wallet(id('extend isolated fork fixture 26600427'),provider);
  assert.equal(await provider.getCode(signer.address),'0x');
  await rpc('anvil_setBalance',[signer.address,'0x56bc75e2d63100000']);
  const payer = await signer.getAddress();
  provider.pollingInterval = 100;
  // Keep historical feed timestamps fresh even when replaying months later.
  await rpc('evm_setNextBlockTimestamp',[(await provider.getBlock(block)).timestamp + 1]);
  const extend = await new ContractFactory(artifact.abi,artifact.evm.bytecode.object,signer).deploy();
  await extend.waitForDeployment();
  const target = await extend.getAddress();
  const reverse = new Contract('0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb',[
    'function setName(string)', 'function claimWithResolver(address,address)'
  ],signer);
  const addrV2 = '0xd6d8369e55c94ae8afa714e6cf7ab5be54d5cc81';
  const addrV1 = '0x56c447f308f463a01121c41e72b0e7e7557fcb68';
  const usdc = new Contract('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',['function balanceOf(address) view returns(uint256)', 'function allowance(address,address) view returns(uint256)'],provider);
  const weth = new Contract('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',usdc.interface,provider);
  const year = 31536000n, cap = 6n*year;
  async function price(address) {
    const feed = new Contract(address,['function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)'],provider);
    return (await feed.latestRoundData())[1];
  }
  const ethFeed = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
  const usdcFeed = '0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6';
  const [ethPrice,usdcPrice] = await Promise.all([price(ethFeed),price(usdcFeed)]);
  const numerator = ethPrice * 10000n;
  const denominator = usdcPrice * 10n**12n * 10100n;
  const valueFor = fee => (fee*denominator+numerator-1n)/numerator;
  const usdcBudget = value => value*numerator/denominator;
  const nameRenewed = new Interface(['event NameRenewed(uint256 indexed tokenId,string label,uint64 duration,uint64 newExpiry,address paymentToken,bytes32 indexed referrer,uint256 amount)']);
  const v2Registry = new Contract('0xf60aba43e1f7f3dab1186ff03b561401c9df85e2',
    ['function getExpiry(uint256) view returns(uint64)'],provider);
  const nameCases = [['nick',true],['vitalik',false]];
  const transfer = new Interface(['event Transfer(address indexed from,address indexed to,uint256 value)']);
  const approval = new Interface(['event Approval(address indexed owner,address indexed spender,uint256 value)']);

  async function withSnapshot(check) {
    const snapshot = await rpc('evm_snapshot');
    try { return await check(); } finally { assert(await rpc('evm_revert',[snapshot])); }
  }

  async function nameState(label,isV2) {
    const name = label+'.eth';
    const renewer = new Contract(isV2?addrV2:addrV1,[
      'function getRenewPrice(string,uint64,address) view returns(uint256)',
      'function isRenewable(string) view returns(bool)'
    ],provider);
    const expiryRegistry = isV2
      ? v2Registry
      : new Contract('0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85',['function nameExpires(uint256) view returns(uint256)'],provider);
    const expiry = () => expiryRegistry[isV2?'getExpiry':'nameExpires'](id(label));
    const quote = seconds => renewer.getRenewPrice(label,seconds,usdc.target);
    const beforeExpiry = await expiry();
    const beforeV2Expiry = isV2 ? beforeExpiry : await v2Registry.getExpiry(id(label));
    return {label,name,version:isV2?'v2':'unmigrated-v1',renewer,expiry,quote,beforeExpiry,beforeV2Expiry};
  }

  async function renewAndCheck(state,value,caseTime) {
    const {label,name,version,renewer,expiry,quote,beforeExpiry,beforeV2Expiry} = state;
    const before = await provider.getBalance(payer);
    await rpc('evm_setNextBlockTimestamp',[caseTime]);
    const tx = await signer.sendTransaction({to:target,value,data:'0x',gasLimit:3000000});
    const receipt = await tx.wait();
    const parse = (contract, iface, eventName) => receipt.logs.filter(l=>l.address.toLowerCase()===contract.toLowerCase())
      .map(l=>iface.parseLog(l)).find(e=>e?.name===eventName)?.args;
    const event = parse(target,extend.interface,'Renewed');
    const official = parse(renewer.target,nameRenewed,'NameRenewed');
    assert.equal(event.name,name); assert.equal(event.node,namehash(name)); assert.equal(event.payer,payer);
    assert.equal(event.renewer.toLowerCase(),renewer.target.toLowerCase());
    assert.equal(event.ethReceived,value); assert.equal(event.ethSpent+event.ethRefunded,value);
    assert(event.ethRefunded>0n);
    assert.equal(event.newExpiry,beforeExpiry+event.duration);
    assert.equal(official.amount,event.usdcPaid); assert.equal(official.duration,event.duration);
    assert.equal(official.label,label); assert.equal(official.paymentToken.toLowerCase(),usdc.target.toLowerCase());
    assert.equal(official.newExpiry,beforeV2Expiry + event.duration);

    const transfersFromTarget = (receipt, token) => receipt.logs
      .filter(log => log.address.toLowerCase() === token.toLowerCase())
      .map(log => transfer.parseLog(log))
      .filter(log => log?.name === 'Transfer' && log.args.from.toLowerCase() === target.toLowerCase())
      .reduce((sum,log) => sum + log.args.value,0n);
    assert.equal(transfersFromTarget(receipt,usdc.target),event.usdcPaid);
    assert.equal(transfersFromTarget(receipt,weth.target),event.ethSpent);
    const approved = receipt.logs.filter(log=>log.address.toLowerCase()===usdc.target.toLowerCase())
      .map(log=>approval.parseLog(log)).find(log=>log?.name==='Approval' &&
        log.args.owner.toLowerCase()===target.toLowerCase() &&
        log.args.spender.toLowerCase()===renewer.target.toLowerCase());
    assert(approved,'Extend approves its own USDC inside this transaction');
    assert.equal(approved.args.value,event.usdcPaid);

    const [after,actualExpiry,reservedExpiry,userAllowance,contractAllowance,usdcBalance,wethBalance,ethBalance,fee] =
      await Promise.all([provider.getBalance(payer,receipt.blockNumber),expiry(),v2Registry.getExpiry(id(label)),
        usdc.allowance(payer,target),usdc.allowance(target,renewer.target),usdc.balanceOf(target),
        weth.balanceOf(target),provider.getBalance(target),quote(event.duration)]);
    assert.equal(before-after,event.ethSpent+receipt.fee);
    assert.equal(actualExpiry,event.newExpiry);
    assert.equal(reservedExpiry,official.newExpiry);
    assert.deepEqual([userAllowance,contractAllowance,usdcBalance,wethBalance,ethBalance],[0n,0n,0n,0n,0n]);
    assert.equal(event.usdcPaid,fee);
    assert(fee<=usdcBudget(value));

    return {name,version,weiIn:String(value),ethSpent:formatEther(event.ethSpent),ethRefund:formatEther(event.ethRefunded),
      usdc:formatUnits(event.usdcPaid,6),seconds:String(event.duration),beforeExpiry:String(beforeExpiry),
      newExpiry:String(event.newExpiry),officialNewExpiry:String(official.newExpiry),expiryOffset:String(beforeV2Expiry-beforeExpiry),
      gasUsed:String(receipt.gasUsed),gasPriceWei:String(receipt.gasPrice),gasFeeWei:String(receipt.fee),tx:receipt.hash,checksPassed:true};
  }

  if (primaryNameOnly) {
    await checkPrimaryName();
    for (const [label,isV2] of nameCases) {
      await (await reverse.setName(label+'.eth')).wait();
      const state = await nameState(label,isV2);
      const time = (await provider.getBlock('latest')).timestamp + 1;
      const result = await renewAndCheck(state,parseEther('0.001'),time);
      assert(BigInt(result.seconds)>0n);
      console.log(JSON.stringify(result));
    }
    return;
  }

  await withSnapshot(async () => {
    for (const [label,isV2] of nameCases) {
      await (await reverse.setName(label+'.eth')).wait();
      const time = (await provider.getBlock('latest')).timestamp + 1;
      const state = await nameState(label,isV2);
      const capFee = await state.quote(cap);
      const threshold = valueFor(capFee);
      for (const side of [-1n,1n]) {
        await withSnapshot(async () => {
          const value = threshold+side;
          const result = await renewAndCheck(state,value,time);
          const duration = BigInt(result.seconds);
          const budget = usdcBudget(value);
          if (side===1n) assert.equal(duration,cap);
          else {
            assert(duration>=3n*year && duration<cap);
            assert(await state.quote(duration+1n)>budget);
            assert(capFee>budget);
          }
          results.push({...result,side:String(side),thresholdWei:String(threshold)});
          console.log(JSON.stringify(results.at(-1)));
        });
      }
    }
    await assert.rejects(provider.call({from:payer,to:target,value:1n}), e=>e.data===id('InsufficientBudget()').slice(0,10));
    await (await reverse.setName('sub.nick.eth')).wait();
    await assert.rejects(provider.call({from:payer,to:target,value:10n**18n}), e=>e.data===id('InvalidName()').slice(0,10));
  });

  const regressions = runRegressions ? await checkRegressions() : undefined;
  writeFileSync(outputFile,JSON.stringify({
    forkBlock:block, forkBlockHash:hash, hardfork:meta.hardFork ?? 'osaka',
    compiler:solc.version(),optimizerRuns:200,viaIR:true,evmVersion:'cancun',
    sourceSha256:createHash('sha256').update(readFileSync(filename)).digest('hex'),
    swapFee:500,maxInputBps:10100,thresholdBasis:'six-year official USDC quote converted at protected feed rate',
    results,negativeChecks:['1 wei rejected','subdomain rejected'],regressions,
    allPassed:true
  },null,2)+'\n');
  console.log('PASS: four single-transfer renewals and settlement assertions.' +
    (runRegressions ? ' Reverse routing and grace-period regressions passed.' : ''));

  async function checkPrimaryName() {
    const name = 'extend.eth';
    const node = namehash(name);
    const registry = new Contract('0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e',[
      'function owner(bytes32) view returns(address)', 'function resolver(bytes32) view returns(address)'
    ],provider);
    const universal = new Contract('0xcffd2ae680cd110d28739a70922636b5937b022b',[
      'function resolve(bytes,bytes) view returns(bytes,address)',
      'function reverse(bytes,uint256) view returns(string,address,address)',
      'error ReverseAddressMismatch(string,bytes)'
    ],provider);
    const records = new Interface([
      'function name(bytes32) view returns(string)', 'function addr(bytes32) view returns(address)',
      'function setAddr(bytes32,address)'
    ]);
    async function lookup(label, method) {
      const [encoded] = await universal.resolve(dnsEncode(label),records.encodeFunctionData(method,[namehash(label)]));
      return records.decodeFunctionResult(method,encoded)[0];
    }

    const reverseName = target.slice(2).toLowerCase()+'.addr.reverse';
    assert.equal(await lookup(reverseName,'name'),name,'The constructor writes the contract reverse record');
    const previousAddress = await lookup(name,'addr');
    assert.notEqual(previousAddress,target);
    await assert.rejects(universal.reverse(target,60), error=>error.revert?.name==='ReverseAddressMismatch');

    // At this anchor extend.eth is unmigrated. Write using its real manager and resolver on the fork.
    const [manager,resolver] = await Promise.all([registry.owner(node),registry.resolver(node)]);
    await rpc('anvil_impersonateAccount',[manager]);
    try {
      await rpc('anvil_setBalance',[manager,toQuantity(parseEther('1'))]);
      const hash = await rpc('eth_sendTransaction',[{
        from:manager, to:resolver, data:records.encodeFunctionData('setAddr',[node,target]), gas:'0x493e0'
      }]);
      let receipt;
      for (let attempt = 0; attempt < 50 && !receipt; attempt++) {
        receipt = await rpc('eth_getTransactionReceipt',[hash]);
        if (!receipt) await delay(100);
      }
      assert.equal(receipt?.status,'0x1','The fork-only forward record update must succeed');
    } finally {
      await rpc('anvil_stopImpersonatingAccount',[manager]);
    }

    assert.equal(await lookup(name,'addr'),target);
    assert.equal((await universal.reverse(target,60))[0],name);
    console.log(`PASS: ${name} resolves to ${target}, and its verified Ethereum primary name is ${name}.`);
  }

  async function checkRegressions() {
    const defaultReverse = await withSnapshot(async () => {
      const registrar = new Contract('0x283F227c4Bd38ecE252C4Ae7ECE650B0e913f1f9',[
        'function setName(string)', 'function nameForAddr(address) view returns(string)'
      ],signer);
      const legacyRegistry = new Contract('0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e',
        ['function resolver(bytes32) view returns(address)'],provider);
      const reverseNode = namehash(payer.slice(2).toLowerCase()+'.addr.reverse');
      const onlyDefault = [];
      for (const [label,isV2] of nameCases) {
        const state = await nameState(label,isV2);
        await (await registrar.setName(state.name)).wait();
        assert.equal(await legacyRegistry.resolver(reverseNode),ZeroAddress);
        assert.equal(await registrar.nameForAddr(payer),state.name);
        onlyDefault.push(await withSnapshot(() => renewWithCap(state,false)));
      }
      const ethereum = await nameState('nick',true);
      const fallback = await nameState('vitalik',false);
      assert.equal(await registrar.nameForAddr(payer),fallback.name);
      await (await reverse.setName(ethereum.name)).wait();
      const ethereumRecordWins = await withSnapshot(() => renewWithCap(ethereum,false));
      assert.equal(await fallback.expiry(),fallback.beforeExpiry);
      await (await reverse.setName('')).wait();
      assert.notEqual(await legacyRegistry.resolver(reverseNode),ZeroAddress);
      assert.equal(await registrar.nameForAddr(payer),fallback.name);
      const invalidName = extend.interface.encodeErrorResult('InvalidName');
      await assert.rejects(provider.call({from:payer,to:target,value:10n**18n}), e=>e.data===invalidName);
      console.log('PASS: default-only on both registrars, Ethereum record priority, explicit empty record.');
      const artifact = compilation.contracts['CustomReverse.sol'].CustomReverse;
      const custom = await new ContractFactory(artifact.abi,artifact.evm.bytecode.object,signer).deploy();
      await custom.waitForDeployment();
      assert.equal(await custom.name(reverseNode),ethereum.name);

      const customResolver = await withSnapshot(async () => {
        await (await reverse.claimWithResolver(payer,custom.target)).wait();
        assert.equal(await legacyRegistry.resolver(reverseNode),custom.target);
        return renewWithCap(fallback,true);
      });

      // Even a recognized address must use the official path if its bytecode changes.
      const ethereumResolver = '0xF29100983E058B709F3D539b0c765937B804AC15';
      assert.equal(await legacyRegistry.resolver(reverseNode),ethereumResolver);
      await rpc('anvil_setCode',[ethereumResolver,await provider.getCode(custom.target)]);
      const changedResolverCode = await renewWithCap(fallback,true);
      console.log('PASS: custom resolver and changed resolver bytecode use official resolution.');
      return {onlyDefault,ethereumRecordWins,explicitEmptyRejected:true,customResolver,changedResolverCode};
    });

    const gracePeriod = await withSnapshot(async () => {
      const feedArtifact = compilation.contracts['FixedFeed.sol'].FixedFeed;
      const feedFactory = new ContractFactory(feedArtifact.abi,feedArtifact.evm.bytecode.object);
      for (const [address,answer] of [[ethFeed,ethPrice],[usdcFeed,usdcPrice]]) {
        const creation = await feedFactory.getDeployTransaction(answer);
        const runtime = await provider.call(creation);
        assert.notEqual(runtime,'0x');
        await rpc('anvil_setCode',[address,runtime]);
      }
      const registrarChecks = [];
      for (const [label,isV2] of nameCases) {
        registrarChecks.push(await withSnapshot(() => checkGracePeriod(label,isV2)));
      }
      return registrarChecks;
    });
    return {defaultReverse,gracePeriod};
  }

  async function renewWithCap(state,expectOfficialResolve) {
    const time = (await provider.getBlock('latest')).timestamp + 1;
    const value = valueFor(await state.quote(cap))+1n;
    const result = await renewAndCheck(state,value,time);
    assert.equal(BigInt(result.seconds),cap);
    const trace = await rpc('debug_traceTransaction',[result.tx,{tracer:'callTracer'}]);
    const officialResolver = '0xeeeeeeee14d718c2b47d9923deab1335e144eeee';
    const resolveSelector = id('resolve(bytes,bytes)').slice(0,10);
    const usedOfficialResolve = trace.calls.some(call =>
      call.to?.toLowerCase()===officialResolver && call.input?.startsWith(resolveSelector));
    assert.equal(usedOfficialResolve,expectOfficialResolve);
    return result;
  }

  async function checkGracePeriod(label,isV2) {
    const day = 86400n;
    const state = await nameState(label,isV2);
    await (await reverse.setName(state.name)).wait();
    const shortValue = valueFor(await state.quote(5n*day));
    let affordable = 5n*day;
    while (await state.quote(affordable+1n)<=usdcBudget(shortValue)) affordable++;
    const shortTransfer = {from:payer,to:target,value:shortValue};
    const errorAt = minimum => extend.interface.encodeErrorResult('InsufficientRenewalDuration',[affordable,minimum]);

    await mineAt(state.beforeExpiry+affordable);
    assert(await state.renewer.isRenewable(label));
    await assert.rejects(provider.call(shortTransfer),e=>e.data===errorAt(affordable+1n));

    const expiredAt = state.beforeExpiry+15n*day;
    await mineAt(expiredAt);
    assert(await state.renewer.isRenewable(label));
    const expectedError = errorAt(15n*day+1n);
    await assert.rejects(provider.call(shortTransfer),e=>e.data===expectedError);
    const trace = await rpc('debug_traceCall',[
      {...shortTransfer,value:toQuantity(shortValue),gas:toQuantity(3000000)},'latest',{tracer:'callTracer'}
    ]);
    assert.equal(trace.output,expectedError);
    const swapTargets = [weth.target,usdc.target,'0xE592427A0AEce92De3Edee1F18E0157C05861564']
      .map(address=>address.toLowerCase());
    function checkNoSettlement(call) {
      assert(!swapTargets.includes(call.to?.toLowerCase()),'Insufficient duration must revert before swapping');
      if (call.to?.toLowerCase()===state.renewer.target.toLowerCase()) {
        assert.notEqual(call.input?.slice(0,10),id('renew((string,uint64,bytes32),address)').slice(0,10));
      }
      for (const nested of call.calls??[]) checkNoSettlement(nested);
    }
    checkNoSettlement(trace);

    const success = await withSnapshot(async () => {
      const value = valueFor(await state.quote(16n*day));
      const result = await renewAndCheck(state,value,Number(expiredAt+1n));
      assert(BigInt(result.newExpiry)>expiredAt+1n);
      return result;
    });

    await mineAt(state.beforeExpiry+91n*day);
    assert.equal(await state.renewer.isRenewable(label),false);
    const notRenewable = extend.interface.encodeErrorResult('NotRenewable');
    await assert.rejects(provider.call({from:payer,to:target,value:10n**18n}), e=>e.data===notRenewable);
    console.log('PASS: '+state.version+' grace-period error, pre-swap trace, reactivation and ended grace period.');
    return {name:state.name,version:state.version,shortDuration:String(affordable),minimumDuration:String(15n*day+1n),
      exactExpiryRejected:true,insufficientDurationRejectedBeforeSwap:true,success,endedGracePeriodRejected:true};
  }

  async function mineAt(timestamp) {
    await rpc('evm_setNextBlockTimestamp',[Number(timestamp)]);
    await rpc('evm_mine');
    assert.equal((await provider.getBlock('latest')).timestamp,Number(timestamp));
  }
}
