// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IUniversal {
    function resolve(bytes calldata dnsName, bytes calldata query) external view returns (bytes memory, address);
}

interface IToken {
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

interface IWeth is IToken {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

interface IFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

interface IRenewer {
    struct Renewal {
        string label;
        uint64 duration;
        bytes32 referrer;
    }
    function isRenewable(string calldata label) external view returns (bool);
    function rentPriceOracle() external view returns (address);
    function getRenewPrice(string calldata label, uint64 duration, address token) external view returns (uint256);
    function renew(Renewal calldata data, address token) external;
}

interface IV2Registry {
    function getExpiry(uint256 id) external view returns (uint64);
}

interface IV1Base {
    function nameExpires(uint256 id) external view returns (uint256);
}

interface ISwap {
    struct ExactOutputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 deadline;
        uint256 amountOut;
        uint256 amountInMaximum;
        uint160 sqrtPriceLimitX96;
    }
    function exactOutputSingle(ExactOutputSingleParams calldata params) external payable returns (uint256 spent);
}

/// @notice Mainnet prototype. A plain ETH transfer renews the caller's onchain reverse record.
contract Extend {
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    IWeth constant WETH = IWeth(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2);
    ISwap constant ROUTER = ISwap(0xE592427A0AEce92De3Edee1F18E0157C05861564);
    IUniversal constant RESOLVER = IUniversal(0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe);
    IRenewer constant V2 = IRenewer(0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81);
    IRenewer constant V1 = IRenewer(0x56c447F308F463A01121C41E72b0E7e7557fCb68);
    IV2Registry constant REGISTRY = IV2Registry(0xf60aba43E1f7F3DAB1186Ff03B561401C9Df85E2);
    IV1Base constant BASE = IV1Base(0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85);
    address constant PRICE_MODEL = 0x76F29609A363a8A1a2a6abe2e859C0F8916Af469;
    IFeed constant ETH_USD = IFeed(0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419);
    IFeed constant USDC_USD = IFeed(0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6);

    uint64 constant YEAR = 365 days;
    uint64 constant CAP = 6 * YEAR;
    uint256 constant BPS = 10000;
    uint256 constant MAX_INPUT_BPS = 10100; // 1% over independent reference, pool fee included
    uint256 private lock = 1;

    error InvalidName();
    error NotRenewable();
    error UnknownPriceModel();
    error BadFeed();
    error InsufficientBudget();
    error SettlementFailed();
    error Reentrant();

    event Renewed(
        address indexed payer,
        bytes32 indexed node,
        address indexed renewer,
        string name,
        uint256 ethReceived,
        uint256 ethSpent,
        uint256 ethRefunded,
        uint256 usdcPaid,
        uint64 duration,
        uint256 newExpiry
    );

    receive() external payable {
        if (msg.sender == address(WETH)) return; // WETH9.withdraw sends with a gas stipend
        if (lock != 1) revert Reentrant();
        lock = 2;
        _renew();
        lock = 1;
    }

    function _renew() private {
        if (msg.value == 0) revert InsufficientBudget();
        string memory name = _reverse(msg.sender);
        string memory label = _label(name);
        IRenewer renewer = V2.isRenewable(label) ? V2 : V1;
        if (renewer == V1 && !V1.isRenewable(label)) revert NotRenewable();
        if (renewer.rentPriceOracle() != PRICE_MODEL) revert UnknownPriceModel();

        uint256 ethPrice = _price(ETH_USD, 2 hours);
        uint256 usdcPrice = _price(USDC_USD, 25 hours);
        if (usdcPrice < 98e6 || usdcPrice > 102e6) revert BadFeed();
        // One wei of budget buys numerator/denominator USDC base units.
        uint256 numerator = ethPrice * BPS;
        uint256 denominator = usdcPrice * 1e12 * MAX_INPUT_BPS;
        (uint64 duration, uint256 fee) = _duration(renewer, label, msg.value * numerator / denominator);
        uint256 maxWei = (fee * denominator + numerator - 1) / numerator;
        uint256 balanceBefore = IToken(USDC).balanceOf(address(this));
        uint256 spent = _swap(fee, maxWei);
        if (!IToken(USDC).approve(address(renewer), fee)) revert SettlementFailed();
        renewer.renew(IRenewer.Renewal(label, duration, 0), USDC);
        if (IToken(USDC).balanceOf(address(this)) != balanceBefore) revert SettlementFailed();

        bytes32 id = keccak256(bytes(label));
        uint256 expiry = renewer == V2 ? REGISTRY.getExpiry(uint256(id)) : BASE.nameExpires(uint256(id));
        if (expiry <= block.timestamp) revert NotRenewable();
        uint256 refund = msg.value - spent;
        if (refund != 0) {
            (bool ok,) = msg.sender.call{value: refund}("");
            if (!ok) revert SettlementFailed();
        }
        bytes32 ethNode = keccak256(abi.encode(bytes32(0), keccak256("eth")));
        emit Renewed(
            msg.sender,
            keccak256(abi.encode(ethNode, id)),
            address(renewer),
            name,
            msg.value,
            spent,
            refund,
            fee,
            duration,
            expiry
        );
    }

    function _swap(uint256 fee, uint256 maxWei) private returns (uint256 spent) {
        WETH.deposit{value: maxWei}();
        if (!WETH.approve(address(ROUTER), maxWei)) revert SettlementFailed();
        spent = ROUTER.exactOutputSingle(
            ISwap.ExactOutputSingleParams(address(WETH), USDC, 500, address(this), block.timestamp, fee, maxWei, 0)
        );
        if (spent < maxWei) {
            if (!WETH.approve(address(ROUTER), 0)) revert SettlementFailed();
            WETH.withdraw(maxWei - spent);
        }
    }

    function _price(IFeed feed, uint256 maxAge) private view returns (uint256) {
        (, int256 answer,, uint256 updated,) = feed.latestRoundData();
        if (
            feed.decimals() != 8 || answer <= 0 || updated == 0 || updated > block.timestamp
                || block.timestamp - updated > maxAge
        ) revert BadFeed();
        return uint256(answer);
    }

    function _duration(IRenewer r, string memory label, uint256 budget) private view returns (uint64, uint256) {
        // Immutable discount points for PRICE_MODEL, confirmed against getDiscountPoints().
        // Each interval is monotone. Only search the longest interval with an affordable start.
        uint64[4] memory starts = [CAP, 3 * YEAR, 2 * YEAR, uint64(1)];
        uint64 high = CAP;
        for (uint256 i; i < starts.length; ++i) {
            uint64 low = starts[i];
            uint256 fee = r.getRenewPrice(label, low, USDC);
            if (fee <= budget) {
                while (low < high) {
                    uint64 mid = low + (high - low + 1) / 2;
                    uint256 quote = r.getRenewPrice(label, mid, USDC);
                    if (quote <= budget) {
                        low = mid;
                        fee = quote;
                    } else {
                        high = mid - 1;
                    }
                }
                return (low, fee);
            }
            high = low - 1;
        }
        revert InsufficientBudget();
    }

    function _reverse(address payer) private view returns (string memory) {
        bytes memory label = new bytes(40);
        bytes16 digits = "0123456789abcdef";
        uint160 value = uint160(payer);
        for (uint256 i = 40; i != 0;) {
            label[--i] = digits[value & 15];
            value >>= 4;
        }
        bytes32 reverse = keccak256(abi.encode(bytes32(0), keccak256("reverse")));
        bytes32 parent = keccak256(abi.encode(reverse, keccak256("addr")));
        bytes32 node = keccak256(abi.encode(parent, keccak256(label)));
        (bytes memory record,) = RESOLVER.resolve(
            bytes.concat(hex"28", label, hex"04", "addr", hex"07", "reverse", hex"00"),
            abi.encodeWithSignature("name(bytes32)", node)
        );
        return abi.decode(record, (string));
    }

    function _label(string memory name) private pure returns (string memory) {
        bytes memory value = bytes(name);
        if (value.length <= 4 || value.length > 259) revert InvalidName();
        uint256 end = value.length - 4;
        if (value[end] != "." || value[end + 1] != "e" || value[end + 2] != "t" || value[end + 3] != "h") {
            revert InvalidName();
        }
        bytes memory label = new bytes(end);
        for (uint256 i; i < end; ++i) {
            if (value[i] == "." || value[i] == 0) revert InvalidName();
            label[i] = value[i];
        }
        return string(label);
    }
}
