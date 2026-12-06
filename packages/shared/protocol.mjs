import { AbiCoder, TypedDataEncoder, keccak256 } from 'ethers';

const fields = entries => entries.map(([type, name]) => ({ type, name }));

export const offerTypes = {
  Offer: fields([
    ['address', 'provider'], ['string', 'providerName'], ['string', 'machineClass'],
    ['string', 'region'], ['string', 'providerEndpoint'], ['bytes32', 'benchmarkSpecHash'],
    ['uint256', 'slotStart'], ['uint256', 'slotEnd'], ['uint256', 'price'],
    ['uint256', 'bondAmount'], ['uint256', 'availabilityThreshold'], ['uint256', 'throughputThreshold'],
    ['address', 'paymentToken'], ['bool', 'resaleAllowed'], ['address', 'verifier'],
    ['uint256', 'expiry'], ['uint256', 'offerNonce'], ['uint256', 'reportDeadline'],
  ]),
};

export const reportTypes = {
  Report: fields([
    ['uint256', 'slotId'], ['bytes32', 'benchmarkSpecHash'], ['uint256', 'windowStart'],
    ['uint256', 'windowEnd'], ['uint256', 'measuredThroughput'], ['uint256', 'measuredAvailability'],
    ['bytes32', 'reportHash'], ['uint256', 'nonce'], ['uint256', 'expiry'],
  ]),
};

export function marketDomain(chainId, marketAddress, name = 'Vowshift') {
  return { name, version: '1', chainId, verifyingContract: marketAddress };
}

export function offerTermsHash(offer) {
  return TypedDataEncoder.hashStruct('Offer', offerTypes, offer);
}

export function dealId(chainId, marketAddress, slotId, termsHash) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'address', 'uint256', 'bytes32'], [chainId, marketAddress, slotId, termsHash],
  ));
}
