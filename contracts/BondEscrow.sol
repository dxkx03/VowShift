// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Offer, Report, Terms} from "./Terms.sol";

interface IReservationMarket {
    function listFromEscrow(Offer calldata offer, bytes calldata signature, address funder) external returns (uint256);
    function getOffer(uint256 slotId) external view returns (Offer memory);
    function startSlot(uint256 slotId) external returns (address);
    function reportDigest(Report calldata report) external view returns (bytes32);
}

contract BondEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Bond {
        address funder;
        uint256 amount;
        bool closed;
    }

    IReservationMarket public immutable market;
    IERC20 public immutable token;
    mapping(uint256 => Bond) public bonds;
    mapping(address => address) public fundingProvider;

    event BondLocked(uint256 indexed slotId, address indexed funder, uint256 amount);
    event UnsoldRefund(uint256 indexed slotId, address indexed funder, uint256 amount);
    event FundingProviderBound(address indexed funder, address indexed provider);
    event Settled(uint256 indexed slotId, address indexed beneficiary, address indexed funder,
        uint256 payout, uint256 refund, uint256 qualityBps, bytes32 reportHash, bool missingReport);

    constructor(IERC20 token_) {
        token = token_;
        market = IReservationMarket(msg.sender);
    }

    modifier onlyMarket() {
        require(msg.sender == address(market), "market only");
        _;
    }

    /// @notice A governed account can permanently restrict deposits to its own provider signer.
    function restrictFundingTo(address provider) external {
        require(provider != address(0) && fundingProvider[msg.sender] == address(0), "invalid binding");
        fundingProvider[msg.sender] = provider;
        emit FundingProviderBound(msg.sender, provider);
    }

    /// @notice A single governed call both lists a signed offer and locks its entire bond.
    /// The caller approves this escrow as the ERC-20 spender. Refunds return to the caller.
    function fundOffer(Offer calldata offer, bytes calldata signature) external returns (uint256) {
        return market.listFromEscrow(offer, signature, msg.sender);
    }

    function lock(uint256 slotId, address provider, address funder, uint256 amount) external onlyMarket nonReentrant {
        address permitted = fundingProvider[funder];
        require(permitted == address(0) || provider == permitted, "provider outside funding policy");
        require(bonds[slotId].funder == address(0), "bond exists");
        bonds[slotId] = Bond(funder, amount, false);
        uint256 beforeBalance = token.balanceOf(address(this));
        token.safeTransferFrom(funder, address(this), amount);
        require(token.balanceOf(address(this)) - beforeBalance == amount, "inexact bond transfer");
        emit BondLocked(slotId, funder, amount);
    }

    function releaseUnsold(uint256 slotId) external onlyMarket nonReentrant {
        Bond storage bond = _openBond(slotId);
        bond.closed = true;
        token.safeTransfer(bond.funder, bond.amount);
        emit UnsoldRefund(slotId, bond.funder, bond.amount);
    }

    function settle(Report calldata report, bytes calldata signature) external nonReentrant {
        uint256 slotId = report.slotId;
        Bond storage bond = _openBond(slotId);
        Offer memory offer = market.getOffer(slotId);
        require(block.timestamp >= offer.slotEnd && block.timestamp <= offer.reportDeadline, "outside reporting window");
        require(report.expiry >= block.timestamp, "report expired");
        require(report.windowStart == offer.slotStart && report.windowEnd == offer.slotEnd, "wrong window");
        require(report.benchmarkSpecHash == offer.benchmarkSpecHash && report.reportHash != bytes32(0), "wrong benchmark or artifact");
        require(report.measuredAvailability <= Terms.BPS, "invalid availability");
        require(ECDSA.recover(market.reportDigest(report), signature) == offer.verifier, "invalid verifier");

        address beneficiary = market.startSlot(slotId);
        // The signed threshold is bounded at listing. Keeping the ratio as integers until
        // the final division avoids a one-unit error from first rounding quality to basis points.
        uint256 maximum = offer.throughputThreshold * Terms.BPS;
        uint256 delivered = Math.min(report.measuredThroughput, offer.throughputThreshold) * report.measuredAvailability;
        uint256 payout = Math.min(bond.amount, Math.mulDiv(offer.price, maximum - delivered, maximum));
        _distribute(slotId, beneficiary, bond, payout, delivered / offer.throughputThreshold, report.reportHash, false);
    }

    function settleMissingReport(uint256 slotId) external nonReentrant {
        Bond storage bond = _openBond(slotId);
        Offer memory offer = market.getOffer(slotId);
        require(block.timestamp > offer.reportDeadline, "reporting window open");
        address beneficiary = market.startSlot(slotId);
        _distribute(slotId, beneficiary, bond, bond.amount, 0, bytes32(0), true);
    }

    function _openBond(uint256 slotId) private view returns (Bond storage bond) {
        bond = bonds[slotId];
        require(bond.funder != address(0) && !bond.closed, "no open bond");
    }

    function _distribute(uint256 slotId, address beneficiary, Bond storage bond, uint256 payout,
        uint256 qualityBps, bytes32 reportHash, bool missingReport) private {
        bond.closed = true;
        uint256 refund = bond.amount - payout;
        if (payout != 0) token.safeTransfer(beneficiary, payout);
        if (refund != 0) token.safeTransfer(bond.funder, refund);
        emit Settled(slotId, beneficiary, bond.funder, payout, refund, qualityBps, reportHash, missingReport);
    }
}
