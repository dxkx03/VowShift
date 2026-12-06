// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

struct Offer {
    address provider;
    string providerName;
    string machineClass;
    string region;
    string providerEndpoint;
    bytes32 benchmarkSpecHash;
    uint256 slotStart;
    uint256 slotEnd;
    uint256 price;
    uint256 bondAmount;
    uint256 availabilityThreshold;
    uint256 throughputThreshold;
    address paymentToken;
    bool resaleAllowed;
    address verifier;
    uint256 expiry;
    uint256 offerNonce;
    uint256 reportDeadline;
}

struct Report {
    uint256 slotId;
    bytes32 benchmarkSpecHash;
    uint256 windowStart;
    uint256 windowEnd;
    uint256 measuredThroughput;
    uint256 measuredAvailability;
    bytes32 reportHash;
    uint256 nonce;
    uint256 expiry;
}

library Terms {
    uint256 internal constant BPS = 10_000;
    bytes32 internal constant OFFER_TYPEHASH = keccak256(
        "Offer(address provider,string providerName,string machineClass,string region,string providerEndpoint,bytes32 benchmarkSpecHash,uint256 slotStart,uint256 slotEnd,uint256 price,uint256 bondAmount,uint256 availabilityThreshold,uint256 throughputThreshold,address paymentToken,bool resaleAllowed,address verifier,uint256 expiry,uint256 offerNonce,uint256 reportDeadline)"
    );
    bytes32 internal constant REPORT_TYPEHASH = keccak256(
        "Report(uint256 slotId,bytes32 benchmarkSpecHash,uint256 windowStart,uint256 windowEnd,uint256 measuredThroughput,uint256 measuredAvailability,bytes32 reportHash,uint256 nonce,uint256 expiry)"
    );

    function offerHash(Offer calldata o) internal pure returns (bytes32) {
        return keccak256(abi.encode(
            OFFER_TYPEHASH, o.provider, keccak256(bytes(o.providerName)), keccak256(bytes(o.machineClass)),
            keccak256(bytes(o.region)), keccak256(bytes(o.providerEndpoint)), o.benchmarkSpecHash,
            o.slotStart, o.slotEnd, o.price, o.bondAmount, o.availabilityThreshold, o.throughputThreshold,
            o.paymentToken, o.resaleAllowed, o.verifier, o.expiry, o.offerNonce, o.reportDeadline
        ));
    }
}
