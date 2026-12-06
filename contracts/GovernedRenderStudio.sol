// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RenderStudioCredit} from "./RenderStudio.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/// @notice The studio's bounded testnet relayer represents authenticated visitors. The renderer's
/// separate signing key attests to the stored PNGs and elapsed times. Both roles are public and immutable.
contract GovernedRenderStudio is ERC721, EIP712 {
    uint64 public constant PRIMARY_PRICE = 12e6;
    uint64 public constant RESALE_PRICE = 10e6;
    uint64 public constant BOND = 8e6;
    uint32 public constant FRAME_TARGET_MS = 4000;
    uint256 public constant SLOT_LIFETIME = 45 minutes;
    bytes32 public constant REPORT_TYPEHASH = keccak256(
        "StudioReport(bytes32 slotKey,address holder,uint32[4] elapsedMs,bytes32 artifactHash)"
    );

    enum Phase { Missing, Reserved, Resold, Settled, Expired }
    struct Slot {
        address buyerA;
        address holder;
        uint64 expiresAt;
        Phase phase;
        bytes32 artifactHash;
        uint64 payout;
        uint64 refund;
    }

    RenderStudioCredit public immutable token;
    address public immutable relayer;
    address public immutable verifier;
    address public immutable provider;
    address public immutable treasury;
    mapping(bytes32 => bytes32) public quoteCommitments;
    mapping(bytes32 => bool) public usedQuotes;
    mapping(bytes32 => Slot) public slots;
    mapping(bytes32 => mapping(uint8 => uint64)) public actionBlock;
    mapping(address => bool) public usedParticipant;

    event BondFunded(bytes32 indexed slotKey, address indexed treasury, bytes32 indexed quoteCommitment, uint256 amount);
    event Reserved(bytes32 indexed slotKey, address indexed buyerA, uint256 price, uint256 bond);
    event Resold(bytes32 indexed slotKey, address indexed seller, address indexed buyer, uint256 price);
    event Settled(bytes32 indexed slotKey, address indexed beneficiary, bytes32 indexed artifactHash,
        uint256 payout, uint256 refund, uint256 qualityBps);
    event Expired(bytes32 indexed slotKey, address indexed beneficiary, uint256 payout);

    constructor(address relayer_, address verifier_, address provider_, address treasury_)
        ERC721("Vowshift Render Studio Slot", "RSL") EIP712("Vowshift Render Studio", "1")
    {
        require(block.chainid == 11155111 || block.chainid == 31337 || block.chainid == 31338, "testnet only");
        require(relayer_ != address(0) && verifier_ != address(0) && provider_ != address(0), "missing role");
        require(relayer_ != verifier_ && provider_ != relayer_ && provider_ != verifier_, "distinct roles");
        relayer = relayer_;
        verifier = verifier_;
        provider = provider_;
        require(treasury_.code.length != 0 && treasury_ != provider_ && treasury_ != relayer_ &&
            treasury_ != verifier_, "governed treasury required");
        treasury = treasury_;
        token = new RenderStudioCredit(treasury_);
    }

    modifier onlyRelayer() {
        require(msg.sender == relayer, "relayer only");
        _;
    }

    /// @notice The Bloxchain Account executes this call after its target and function policy approves.
    /// Its bond and the buyer's slot are exchanged in one Sepolia transaction.
    function fundAndReserve(bytes32 slotKey, address buyerA, bytes32 quoteCommitment) external {
        require(msg.sender == treasury, "treasury only");
        require(quoteCommitment != bytes32(0) && !usedQuotes[quoteCommitment], "invalid or used quote");
        Slot storage slot = slots[slotKey];
        require(slotKey != bytes32(0) && slot.phase == Phase.Missing, "slot already used or empty");
        _enter(buyerA);
        usedQuotes[quoteCommitment] = true;
        quoteCommitments[slotKey] = quoteCommitment;
        // The original capital belongs to the governed Account. Lock it before collecting the price.
        token.moveForStudio(treasury, address(this), BOND);
        token.moveForStudio(buyerA, treasury, PRIMARY_PRICE);
        _mint(buyerA, uint256(slotKey));
        slot.buyerA = buyerA;
        slot.holder = buyerA;
        slot.expiresAt = uint64(block.timestamp + SLOT_LIFETIME);
        slot.phase = Phase.Reserved;
        actionBlock[slotKey][uint8(Phase.Reserved)] = uint64(block.number);
        emit BondFunded(slotKey, treasury, quoteCommitment, BOND);
        emit Reserved(slotKey, buyerA, PRIMARY_PRICE, BOND);
    }

    function resell(bytes32 slotKey, address buyerB) external onlyRelayer {
        Slot storage slot = slots[slotKey];
        require(slot.phase == Phase.Reserved, "slot not reserved");
        require(block.timestamp <= slot.expiresAt, "slot expired");
        _enter(buyerB);
        token.moveForStudio(buyerB, slot.buyerA, RESALE_PRICE);
        _transfer(slot.buyerA, buyerB, uint256(slotKey));
        slot.holder = buyerB;
        slot.phase = Phase.Resold;
        actionBlock[slotKey][uint8(Phase.Resold)] = uint64(block.number);
        emit Resold(slotKey, slot.buyerA, buyerB, RESALE_PRICE);
    }

    function reportDigest(bytes32 slotKey, address holder, uint32[4] calldata elapsedMs, bytes32 artifactHash)
        public view returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(
            REPORT_TYPEHASH, slotKey, holder, keccak256(abi.encode(elapsedMs)), artifactHash
        )));
    }

    function settle(bytes32 slotKey, uint32[4] calldata elapsedMs, bytes32 artifactHash, bytes calldata signature)
        external onlyRelayer
    {
        Slot storage slot = slots[slotKey];
        require(slot.phase == Phase.Resold, "slot not resold");
        require(block.timestamp <= slot.expiresAt, "slot expired");
        require(artifactHash != bytes32(0), "empty artifact");
        require(ECDSA.recover(reportDigest(slotKey, slot.holder, elapsedMs, artifactHash), signature) == verifier,
            "invalid verifier");

        uint256 elapsed;
        uint256 onTime;
        for (uint256 i; i < elapsedMs.length; ++i) {
            require(elapsedMs[i] != 0, "zero frame time");
            elapsed += elapsedMs[i];
            if (elapsedMs[i] <= FRAME_TARGET_MS) ++onTime;
        }
        uint256 target = uint256(FRAME_TARGET_MS) * elapsedMs.length;
        uint256 delivered = (elapsed < target ? elapsed : target) * onTime;
        uint256 denominator = elapsed * elapsedMs.length;
        uint256 shortfall = PRIMARY_PRICE * (denominator - delivered) / denominator;
        uint64 payout = shortfall < BOND ? uint64(shortfall) : BOND;
        uint64 refund = BOND - payout;

        slot.phase = Phase.Settled;
        slot.artifactHash = artifactHash;
        slot.payout = payout;
        slot.refund = refund;
        actionBlock[slotKey][uint8(Phase.Settled)] = uint64(block.number);
        if (payout != 0) token.transfer(slot.holder, payout);
        if (refund != 0) token.transfer(treasury, refund);
        emit Settled(slotKey, slot.holder, artifactHash, payout, refund, delivered * 10_000 / denominator);
    }

    /// @notice The current holder receives the full cap if no report settles before expiry.
    function expire(bytes32 slotKey) external {
        Slot storage slot = slots[slotKey];
        require(slot.phase == Phase.Reserved || slot.phase == Phase.Resold, "no open slot");
        require(block.timestamp > slot.expiresAt, "slot still open");
        slot.phase = Phase.Expired;
        slot.payout = BOND;
        actionBlock[slotKey][uint8(Phase.Expired)] = uint64(block.number);
        token.transfer(slot.holder, BOND);
        emit Expired(slotKey, slot.holder, BOND);
    }

    function _enter(address participant) private {
        require(participant != address(0) && participant != address(this) && participant != address(token)
            && participant != provider && participant != treasury && participant != relayer && participant != verifier, "invalid participant");
        require(!usedParticipant[participant], "participant already used");
        usedParticipant[participant] = true;
        token.grantStarter(participant);
    }

    // OpenZeppelin safeTransferFrom calls transferFrom. Both external transfer paths must go through
    // the paid resale above, so ownerOf and the payout beneficiary cannot diverge.
    function transferFrom(address, address, uint256) public pure override {
        revert("use studio resale");
    }
}
