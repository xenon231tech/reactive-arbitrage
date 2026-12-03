// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title FlashToken — generic mintable ERC20 used as a test fixture.
/// @notice One deployment per token per chain (FLASH and mUSD on Base
///         Sepolia, FLASH and mUSD on Unichain Sepolia). 1,000,000 minted
///         to the deployer; testnet play money only, no value.
contract FlashToken is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {
        _mint(msg.sender, 1_000_000 ether);
    }
}
