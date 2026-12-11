import { parseAbiItem } from 'viem';

// Extracted from the verified mainnet deployment's ABI.
export const renewedEvent = parseAbiItem(
  'event Renewed(address indexed payer, bytes32 indexed node, address indexed renewer, string name, uint256 ethReceived, uint256 ethSpent, uint256 ethRefunded, uint256 usdcPaid, uint64 duration, uint256 newExpiry)',
);
