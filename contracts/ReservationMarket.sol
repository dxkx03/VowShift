// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BondEscrow} from "./BondEscrow.sol";
import {Offer, Report, Terms} from "./Terms.sol";

contract ReservationMarket is ERC721, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State { Absent, Listed, Purchased, Expired }
    IERC20 public immutable token;
    BondEscrow public immutable escrow;
    uint256 public slotCount;
    mapping(uint256 => Offer) private offers;
    mapping(uint256 => State) public state;
    mapping(address => mapping(uint256 => bool)) public nonceUsed;
    mapping(uint256 => uint256) public asks;
    mapping(uint256 => address) public beneficiaryOf;
    mapping(uint256 => uint256) public ownershipVersion;

    event OfferListed(uint256 indexed slotId, address indexed provider, address indexed funder, bytes32 termsHash, bytes32 dealId);
    event Purchased(uint256 indexed slotId, address indexed buyer, uint256 price);
    event AskPosted(uint256 indexed slotId, address indexed seller, uint256 price);
    event Resold(uint256 indexed slotId, address indexed seller, address indexed buyer, uint256 price);
    event SlotStarted(uint256 indexed slotId, address indexed beneficiary);

    constructor(IERC20 token_) ERC721("Capacity Reservation", "SLOT") EIP712("CapacityRights", "1") {
        require(address(token_).code.length != 0, "invalid payment token");
        token = token_;
        escrow = new BondEscrow(token_);
    }

    function getOffer(uint256 slotId) external view returns (Offer memory) {
        require(state[slotId] != State.Absent, "unknown slot");
        return offers[slotId];
    }

    function reportDigest(Report calldata report) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(Terms.REPORT_TYPEHASH, report)));
    }

    function listSignedOffer(Offer calldata offer, bytes calldata signature) external nonReentrant returns (uint256) {
        return _list(offer, signature, msg.sender);
    }

    function listFromEscrow(Offer calldata offer, bytes calldata signature, address funder) external nonReentrant returns (uint256) {
        require(msg.sender == address(escrow), "escrow only");
        return _list(offer, signature, funder);
    }

    function _list(Offer calldata o, bytes calldata signature, address funder) private returns (uint256 slotId) {
        require(o.resaleAllowed && o.paymentToken == address(token), "incompatible offer");
        require(o.provider != address(0) && o.verifier != address(0) && o.provider != o.verifier, "invalid signers");
        require(o.slotStart > block.timestamp && o.expiry >= block.timestamp && o.slotEnd > o.slotStart
            && o.reportDeadline > o.slotEnd, "invalid offer window");
        require(o.price != 0 && o.bondAmount != 0 && o.benchmarkSpecHash != bytes32(0), "missing terms");
        require(o.throughputThreshold > 0 && o.throughputThreshold <= type(uint128).max
            && o.availabilityThreshold <= Terms.BPS, "invalid threshold");
        require(!nonceUsed[o.provider][o.offerNonce], "offer already used");
        bytes32 termsHash = Terms.offerHash(o);
        require(ECDSA.recover(_hashTypedDataV4(termsHash), signature) == o.provider, "invalid offer signature");

        nonceUsed[o.provider][o.offerNonce] = true;
        slotId = ++slotCount;
        offers[slotId] = o;
        state[slotId] = State.Listed;
        escrow.lock(slotId, o.provider, funder, o.bondAmount);
        emit OfferListed(slotId, o.provider, funder, termsHash, keccak256(abi.encode(block.chainid, address(this), slotId, termsHash)));
    }

    function buy(uint256 slotId) external nonReentrant {
        Offer storage offer = offers[slotId];
        require(state[slotId] == State.Listed, "slot unavailable");
        require(block.timestamp < offer.slotStart && block.timestamp <= offer.expiry, "sale closed");
        state[slotId] = State.Purchased;
        token.safeTransferFrom(msg.sender, offer.provider, offer.price);
        _mint(msg.sender, slotId);
        emit Purchased(slotId, msg.sender, offer.price);
    }

    function expireUnsold(uint256 slotId) external nonReentrant {
        Offer storage offer = offers[slotId];
        require(state[slotId] == State.Listed, "slot unavailable");
        require(block.timestamp >= offer.slotStart || block.timestamp > offer.expiry, "sale open");
        state[slotId] = State.Expired;
        escrow.releaseUnsold(slotId);
    }

    /// @notice Set price to zero to withdraw an outstanding ask.
    function postAsk(uint256 slotId, uint256 price) external {
        require(msg.sender == ownerOf(slotId), "holder only");
        require(block.timestamp < offers[slotId].slotStart, "transfer window closed");
        asks[slotId] = price;
        emit AskPosted(slotId, msg.sender, price);
    }

    function acceptAsk(uint256 slotId, address expectedSeller, uint256 expectedPrice) external nonReentrant {
        address seller = ownerOf(slotId);
        require(seller == expectedSeller && seller != msg.sender, "seller mismatch");
        require(expectedPrice != 0 && asks[slotId] == expectedPrice, "ask mismatch");
        _transfer(seller, msg.sender, slotId);
        token.safeTransferFrom(msg.sender, seller, expectedPrice);
        emit Resold(slotId, seller, msg.sender, expectedPrice);
    }

    function startSlot(uint256 slotId) external returns (address beneficiary) {
        require(state[slotId] == State.Purchased && block.timestamp >= offers[slotId].slotStart, "slot not started");
        beneficiary = beneficiaryOf[slotId];
        if (beneficiary == address(0)) {
            beneficiary = ownerOf(slotId);
            beneficiaryOf[slotId] = beneficiary;
            emit SlotStarted(slotId, beneficiary);
        }
    }

    /// Covers the safe, ordinary and approved-operator ERC-721 transfer paths.
    function _update(address to, uint256 slotId, address auth) internal override returns (address from) {
        require(block.timestamp < offers[slotId].slotStart, "transfer window closed");
        from = super._update(to, slotId, auth);
        delete asks[slotId];
        ++ownershipVersion[slotId];
    }
}
