// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test credits for the controlled demonstration. The deployer is the only issuer.
contract TestPaymentToken is ERC20 {
    address public immutable issuer;

    constructor() ERC20("Capacity Test Credit", "TCR") {
        issuer = msg.sender;
    }

    function decimals() public pure override returns (uint8) { return 6; }

    function mint(address recipient, uint256 amount) external {
        require(msg.sender == issuer, "issuer only");
        _mint(recipient, amount);
    }
}
