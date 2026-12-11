import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {keccak256} from 'ethers';
import solc from 'solc';

const sourcePath = 'contracts/Extend.sol';
const source = readFileSync(sourcePath, 'utf8');
const input = {
  language: 'Solidity',
  sources: {[sourcePath]: {content: source}},
  settings: {
    optimizer: {enabled: true, runs: 200},
    viaIR: true,
    evmVersion: 'cancun',
    outputSelection: {'*': {'*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object']}}
  }
};

const compiled = JSON.parse(solc.compile(JSON.stringify(input)));
for (const diagnostic of compiled.errors ?? []) {
  if (diagnostic.severity === 'error') throw new Error(diagnostic.formattedMessage);
  console.warn(diagnostic.formattedMessage);
}

const {abi, evm} = compiled.contracts[sourcePath].Extend;
const creationBytecode = '0x' + evm.bytecode.object;
const manifest = {
  chainId: 1,
  compiler: solc.version(),
  sourceSha256: createHash('sha256').update(source).digest('hex'),
  creationKeccak256: keccak256(creationBytecode),
  runtimeKeccak256: keccak256('0x' + evm.deployedBytecode.object)
};

const directory = 'dist/deployment';
mkdirSync(directory, {recursive: true});
writeFileSync(directory + '/creation.hex', creationBytecode + '\n');
writeFileSync(directory + '/abi.json', JSON.stringify(abi, null, 2) + '\n');
writeFileSync(directory + '/standard-input.json', JSON.stringify(input, null, 2) + '\n');
writeFileSync(directory + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
