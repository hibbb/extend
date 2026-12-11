import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import solc from 'solc';
import {ContractFactory,JsonRpcProvider} from 'ethers';

const provider = new JsonRpcProvider('http://127.0.0.1:18547',undefined,{cacheTimeout:-1});
assert.equal((await provider.getNetwork()).chainId,31337n);
const meta = await provider.send('anvil_nodeInfo',[]);
assert.equal(meta.forkConfig.forkBlockNumber,26600427);
const root = await provider.send('evm_snapshot',[]);
try {
  const oldSource = readFileSync('test/fixtures/Extend.binary.sol','utf8')
    .replace('function _duration(IRenewer r, string memory label, uint256 budget) private view',
      'function _duration(IRenewer r, string memory label, uint256 budget) internal view');
  const optimized = readFileSync('contracts/Extend.sol','utf8');
  const expose = `
contract Harness is Extend {
    function solve(address renewer, string memory label, uint256 budget) external view returns(uint64,uint256) {
        return _duration(IRenewer(renewer), label, budget);
    }
}
`;
  const checker = `
pragma solidity 0.8.30;
interface IH { function solve(address,string memory,uint256) external view returns(uint64,uint256); }
interface IO {
    function getRenewPrice(string memory,uint64,uint64,address) external view returns(uint256);
}
contract DurationCheck {
    IO constant ORACLE = IO(0x76F29609A363a8A1a2a6abe2e859C0F8916Af469);
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    IH immutable beforeSolver;
    IH immutable afterSolver;
    constructor(address before_,address after_) { beforeSolver=IH(before_); afterSolver=IH(after_); }
    // Quotes the actual mainnet oracle without requiring a name registration.
    // Production renewal tests separately exercise both real stateful renewers.
    function getRenewPrice(string memory label,uint64 d,address) external view returns(uint256) {
        return ORACLE.getRenewPrice(label,0,d,USDC);
    }
    function check(string memory label,uint64[] memory durations) external view returns(uint256 count) {
        for(uint256 i;i<durations.length;i++) {
            uint256 p=ORACLE.getRenewPrice(label,0,durations[i],USDC);
            for(uint256 j;j<3;j++) {
                uint256 budget=p+j-1;
                (bool okBefore,bytes memory before_)=address(beforeSolver).staticcall(
                    abi.encodeCall(IH.solve,(address(this),label,budget)));
                (bool okAfter,bytes memory after_)=address(afterSolver).staticcall(
                    abi.encodeCall(IH.solve,(address(this),label,budget)));
                require(okBefore==okAfter,"success mismatch");
                require(keccak256(before_)==keccak256(after_),"duration/fee mismatch");
                if(okAfter) {
                    (uint64 d,uint256 fee)=abi.decode(after_,(uint64,uint256));
                    require(fee<=budget && fee==ORACLE.getRenewPrice(label,0,d,USDC),"fee");
                    if(d<6*365 days) {
                        // Check the next second and every longer discount boundary.
                        require(ORACLE.getRenewPrice(label,0,d+1,USDC)>budget,"not maximal");
                        uint64[3] memory points=[uint64(2*365 days),3*365 days,6*365 days];
                        for(uint256 k;k<3;k++) if(points[k]>d)
                            require(ORACLE.getRenewPrice(label,0,points[k],USDC)>budget,"missed tier");
                    }
                }
                count++;
            }
        }
    }
}
`;
  const input={language:'Solidity',sources:{
    'before.sol':{content:oldSource+expose},'after.sol':{content:optimized+expose},'check.sol':{content:checker}},
    settings:{optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'cancun',
      outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}};
  const output=JSON.parse(solc.compile(JSON.stringify(input)));
  for(const e of output.errors??[]) assert.notEqual(e.severity,'error',e.formattedMessage);
  const signer=await provider.getSigner(0);provider.pollingInterval=100;
  async function deploy(file,name,args=[]) {
    const a=output.contracts[file][name];
    const c=await new ContractFactory(a.abi,a.evm.bytecode.object,signer).deploy(...args);
    await c.waitForDeployment();return c;
  }
  const before=await deploy('before.sol','Harness');
  const after=await deploy('after.sol','Harness');
  const check=await deploy('check.sol','DurationCheck',[before.target,after.target]);
  const y=31536000n;
  const durations=[1n,2n,y,2n*y-1n,2n*y,2n*y+1n,3n*y-1n,3n*y,3n*y+1n,154813086n,6n*y-1n,6n*y];
  // All three price classes plus a non-ASCII label. Every quoted budget is tested at -1/0/+1 USDC unit.
  const labels=['abc','nick','vitalik','猫猫猫猫猫'];
  const results=[];
  for(const label of labels) {
    const count=await check.check(label,durations,{gasLimit:60000000});
    results.push({label,cases:Number(count)});
    console.log('PASS',label,String(count));
  }
  writeFileSync('test/duration-results.json',JSON.stringify({
    forkBlock:26600427,oracle:'0x76F29609A363a8A1a2a6abe2e859C0F8916Af469',
    budgets:'official quoted duration price -1/0/+1 USDC base unit',
    durations:durations.map(String),results,allPassed:true},null,2)+'\n');
} finally {
  await provider.send('evm_revert',[root]);provider.destroy();
}
