// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IReverseMirrorView {
    function getResolver(bytes calldata dnsName) external view returns (address resolver, bool delegateCall);
}

interface IReverseNameView {
    function name(bytes32 node) external view returns (string memory);
}

interface IReverseWildcardView {
    function resolve(bytes calldata dnsName, bytes calldata query) external view returns (bytes memory);
}

interface IUniversal {
    function findResolver(bytes calldata dnsName) external view returns (address, bytes32, uint256);
    function resolve(bytes calldata dnsName, bytes calldata query) external view returns (bytes memory, address);
}

interface IReverseRegistrar {
    function setName(string calldata name) external returns (bytes32);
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

interface IPriceModel {
    function getBasePrice(string calldata label, uint64 duration) external view returns (uint256);
    function getPaymentTokenRatio(address token) external view returns (uint128 numer, uint128 denom);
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

/// @notice Send ETH to renew the second-level .eth name in your Ethereum reverse record on mainnet.
/// @dev Uses ENS routing for the sender's onchain reverse record and reads recognized resolvers directly.
///      Other lookups use the Universal Resolver's full resolution path. The name's forward address is
///      unchecked. Adds up to six 365-day years and refunds unused ETH to the sender.
///      Chainlink feeds bound the cost of the exact-output Uniswap V3 swap to USDC. This contract
///      approves only the USDC needed by the ENS renewer. All steps are atomic and require no user approval.
contract Extend {
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    IWeth constant WETH = IWeth(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2);
    ISwap constant ROUTER = ISwap(0xE592427A0AEce92De3Edee1F18E0157C05861564);
    IUniversal constant RESOLVER = IUniversal(0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe);
    // These deployed implementations have the same record semantics on the direct and official paths.
    address constant REVERSE_MIRROR = 0x394D8EB4a4fDF599384DeAb25F31d111d755c398;
    bytes32 constant REVERSE_MIRROR_CODE = 0x5870608f2f9ddbf4cb8d5e8b937a79b60a95f1cb1a2d82d4ecd3c0cfcc0778f6;
    address constant ETH_REVERSE_RESOLVER = 0xF29100983E058B709F3D539b0c765937B804AC15;
    bytes32 constant ETH_REVERSE_RESOLVER_CODE = 0x186d03e26f6e0224269c8f7f13a6334d625f1b83812db2045ac7de4f292e9336;
    address constant LEGACY_REVERSE_RESOLVER = 0xA2C122BE93b0074270ebeE7f6b7292C7deB45047;
    bytes32 constant LEGACY_REVERSE_RESOLVER_CODE = 0x2f72e32a16a55c50f3f6ac75e2dd9293f8b1dbd84cf379bbd651ff32c0493f50;
    address constant PUBLIC_RESOLVER_2023 = 0x231b0Ee14048e9dCcD1d247744d114a4EB5E8E63;
    bytes32 constant PUBLIC_RESOLVER_2023_CODE = 0x19257636fde18e27704b400659de2cbaab55488586c18cd5b6d67f6417c8c19a;
    address constant DEFAULT_REVERSE_RESOLVER = 0xA7d635c8de9a58a228AA69353a1699C7Cc240DCF;
    bytes32 constant DEFAULT_REVERSE_RESOLVER_CODE = 0x88c9d051e56abd517dd6c59ca59a610e0b6c12509bdc1d578ed8b66525de38f9;
    IReverseRegistrar constant REVERSE_REGISTRAR = IReverseRegistrar(0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb);
    IRenewer constant V2 = IRenewer(0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81);
    IRenewer constant V1 = IRenewer(0x56c447F308F463A01121C41E72b0E7e7557fCb68);
    IV2Registry constant REGISTRY = IV2Registry(0xf60aba43E1f7F3DAB1186Ff03B561401C9Df85E2);
    IV1Base constant BASE = IV1Base(0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85);
    address constant PRICE_MODEL = 0x76F29609A363a8A1a2a6abe2e859C0F8916Af469;
    IFeed constant ETH_USD = IFeed(0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419);
    IFeed constant USDC_USD = IFeed(0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6);

    bytes32 constant ETH_NODE = 0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae;
    uint64 constant YEAR = 365 days;
    uint64 constant CAP = 6 * YEAR;
    uint256 constant BPS = 10000;
    uint256 constant MAX_INPUT_BPS = 10100; // 1% over independent reference, pool fee included
    uint256 transient private lock;

    error InvalidName();
    error NotRenewable();
    error UnknownPriceModel();
    error BadFeed();
    error InsufficientBudget();
    /// @notice The budget buys too little time to make an expired name active again.
    /// @param duration The affordable duration in seconds.
    /// @param minimumDuration The duration in seconds required for the new expiry to be in the future.
    error InsufficientRenewalDuration(uint64 duration, uint256 minimumDuration);
    error SettlementFailed();
    error Reentrant();

    /// @notice Records a successfully settled renewal, including any refund.
    /// @param payer The account that sent the ETH and received any refund.
    /// @param node The namehash of the renewed name.
    /// @param renewer The official ENS renewal contract used for settlement.
    /// @param name The second-level .eth name that was renewed.
    /// @param ethReceived The budget sent by the payer, in wei.
    /// @param ethSpent The actual swap input, in wei, excluding transaction gas.
    /// @param ethRefunded The unused budget returned to the payer, in wei.
    /// @param usdcPaid The ENS rent paid, in USDC base units (six decimals).
    /// @param duration The time added to the previous expiry, in seconds.
    /// @param newExpiry The actual expiry as a Unix timestamp, read from the registry for this name.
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

    /// @notice Set this deployment's Ethereum reverse record to extend.eth.
    /// @dev The name's ETH address must also point here for ENS to verify it as the primary name.
    constructor() {
        REVERSE_REGISTRAR.setName("extend.eth");
    }

    /// @notice Renew the sender's .eth name with an empty-calldata ETH transfer.
    receive() external payable {
        if (msg.sender == address(WETH)) return; // WETH9.withdraw sends with a gas stipend
        if (lock != 0) revert Reentrant();
        lock = 1;
        _renew();
        lock = 0;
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

        bytes32 id = keccak256(bytes(label));
        uint256 expiry = _expiry(renewer, id);
        if (expiry <= block.timestamp) {
            uint256 minimumDuration = block.timestamp - expiry + 1;
            if (duration < minimumDuration) revert InsufficientRenewalDuration(duration, minimumDuration);
        }

        uint256 maxWei = (fee * denominator + numerator - 1) / numerator;
        uint256 balanceBefore = IToken(USDC).balanceOf(address(this));
        uint256 spent = _swap(fee, maxWei);
        if (!IToken(USDC).approve(address(renewer), fee)) revert SettlementFailed();
        renewer.renew(IRenewer.Renewal(label, duration, 0), USDC);
        if (IToken(USDC).balanceOf(address(this)) != balanceBefore) revert SettlementFailed();

        expiry = _expiry(renewer, id);
        if (expiry <= block.timestamp) revert SettlementFailed();
        uint256 refund = msg.value - spent;
        if (refund != 0) {
            (bool ok,) = msg.sender.call{value: refund}("");
            if (!ok) revert SettlementFailed();
        }
        emit Renewed(
            msg.sender,
            keccak256(abi.encode(ETH_NODE, id)),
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

    function _expiry(IRenewer renewer, bytes32 id) private view returns (uint256) {
        return renewer == V2 ? REGISTRY.getExpiry(uint256(id)) : BASE.nameExpires(uint256(id));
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

    /// @dev Internal so the pricing test harness can call the production solver.
    function _duration(IRenewer r, string memory label, uint256 budget) internal view returns (uint64, uint256) {
        uint256 capFee = r.getRenewPrice(label, CAP, USDC);
        if (capFee <= budget) return (CAP, capFee);

        // PRICE_MODEL's immutable discounts are 11/16, 14/16 and 1 below CAP.
        // Read the raw per-second rate and CURRENT token ratio, not a rounded USDC annual quote.
        IPriceModel model = IPriceModel(PRICE_MODEL);
        uint256 rate = model.getBasePrice(label, 1);
        (uint128 numer, uint128 denom) = model.getPaymentTokenRatio(USDC);
        if (rate == 0 || numer == 0 || denom == 0) revert UnknownPriceModel();
        uint256 limit = budget * uint256(denom) / numer;
        uint64[3] memory starts = [3 * YEAR, 2 * YEAR, uint64(1)];
        uint256[3] memory factors = [uint256(11), 14, 16];
        uint64 high = CAP - 1;
        for (uint256 i; i < starts.length; ++i) {
            // ceil(floor(rate*d*factor/16)*numer/denom) <= budget
            // iff rate*d*factor < (floor(budget*denom/numer)+1)*16.
            // The strict inequality and -1 preserve BOTH oracle rounding steps exactly.
            uint256 candidate = ((limit + 1) * 16 - 1) / (rate * factors[i]);
            if (candidate >= starts[i]) {
                uint64 duration = candidate > high ? high : uint64(candidate);
                uint256 fee = r.getRenewPrice(label, duration, USDC);
                if (fee > budget) revert UnknownPriceModel();
                return (duration, fee);
            }
            high = starts[i] - 1;
        }
        revert InsufficientBudget();
    }

    /// @dev Use ENS's resolver selection to preserve Ethereum record priority and the default fallback.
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
        bytes memory dnsName = bytes.concat(hex"28", label, hex"04", "addr", hex"07", "reverse", hex"00");
        bytes memory query = abi.encodeCall(IReverseNameView.name, (node));
        address resolver = _knownReverseResolver(dnsName, node);
        if (
            (resolver == ETH_REVERSE_RESOLVER && resolver.codehash == ETH_REVERSE_RESOLVER_CODE)
            || (resolver == LEGACY_REVERSE_RESOLVER && resolver.codehash == LEGACY_REVERSE_RESOLVER_CODE)
            || (resolver == PUBLIC_RESOLVER_2023 && resolver.codehash == PUBLIC_RESOLVER_2023_CODE)
        ) {
            // An explicit empty record reaches _label and is rejected there.
            try IReverseNameView(resolver).name(node) returns (string memory name) {
                return name;
            } catch {}
        } else if (resolver == DEFAULT_REVERSE_RESOLVER && resolver.codehash == DEFAULT_REVERSE_RESOLVER_CODE) {
            try IReverseWildcardView(resolver).resolve(dnsName, query) returns (bytes memory raw) {
                return abi.decode(raw, (string));
            } catch {}
        }
        (bytes memory record,) = RESOLVER.resolve(dnsName, query);
        return abi.decode(record, (string));
    }

    function _knownReverseResolver(bytes memory dnsName, bytes32 node) private view returns (address) {
        // Changes to ENS routing or resolver bytecode use the full Universal Resolver path.
        try RESOLVER.findResolver(dnsName) returns (address mirror, bytes32 foundNode, uint256) {
            if (mirror != REVERSE_MIRROR || foundNode != node || mirror.codehash != REVERSE_MIRROR_CODE) {
                return address(0);
            }
            try IReverseMirrorView(mirror).getResolver(dnsName) returns (address resolver, bool delegated) {
                if (!delegated) return resolver;
            } catch {}
        } catch {}
        return address(0);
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
