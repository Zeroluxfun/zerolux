// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {ZeroLuxOrders} from "../src/ZeroLuxOrders.sol";

/// Deploys the orders contract on Robinhood Chain: USDG, Uniswap v3 and the twelve stock tokens the site knows,
/// each with its deepest USDG pool.
/// The owner is the key that deploys; OPERATOR is the key that may fill.
///   OWNER_KEY=... OPERATOR=0x... forge script script/DeployOrders.s.sol --rpc-url $ETH_RPC_URL --broadcast
contract DeployOrders is Script {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA; // Uniswap v3
    address constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2; // Uniswap SwapRouter02

    function run() external {
        require(block.chainid == 4663, "not Robinhood Chain");
        uint256 key = vm.envUint("OWNER_KEY");
        address owner = vm.addr(key);
        address operator = vm.envAddress("OPERATOR");
        address[] memory tokens = new address[](12);
        tokens[0] = 0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9; // AAPL
        tokens[1] = 0x6330D8C3178a418788dF01a47479c0ce7CCF450b; // COIN
        tokens[2] = 0x1b0E319c6A659F002271B69dB8A7df2F911c153E; // GME
        tokens[3] = 0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3; // GOOGL
        tokens[4] = 0xe93237C50D904957Cf27E7B1133b510C669c2e74; // MSFT
        tokens[5] = 0xec262a75e413fAfD0dF80480274532C79D42da09; // MSTR
        tokens[6] = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC; // NVDA
        tokens[7] = 0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A; // PLTR
        tokens[8] = 0xD5f3879160bc7c32ebb4dC785F8a4F505888de68; // QQQ
        tokens[9] = 0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa; // SPCX
        tokens[10] = 0x117cc2133c37B721F49dE2A7a74833232B3B4C0C; // SPY
        tokens[11] = 0x322F0929c4625eD5bAd873c95208D54E1c003b2d; // TSLA

        // The deepest USDG pool of each, by fee tier (read from the chain on 2026-12-07; the contract refuses a pool
        // with no liquidity or a short price record).
        uint24[] memory fees = new uint24[](12);
        fees[0] = 3000; // AAPL
        fees[1] = 500; // COIN
        fees[2] = 10000; // GME
        fees[3] = 500; // GOOGL
        fees[4] = 3000; // MSFT
        fees[5] = 10000; // MSTR
        fees[6] = 500; // NVDA
        fees[7] = 3000; // PLTR
        fees[8] = 500; // QQQ
        fees[9] = 3000; // SPCX
        fees[10] = 500; // SPY
        fees[11] = 3000; // TSLA

        vm.startBroadcast(key);
        ZeroLuxOrders desk = new ZeroLuxOrders(USDG, FACTORY, ROUTER, owner, operator, tokens, fees);
        vm.stopBroadcast();

        console.log("owner   ", owner);
        console.log("operator", operator);
        console.log("orders  ", address(desk));
    }
}
