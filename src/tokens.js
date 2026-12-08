// The tokens and the Uniswap contracts Zero Lux knows on Robinhood Chain. Kept apart from the code that uses them
// (src/act.js, src/stocks.js, src/limit.js) so each can read the list without loading the others.
import { parseAbi } from 'viem';
import { USDG } from './chain.js';

export const ROUTER = '0xCaf681a66D020601342297493863E78C959E5cb2'; // Uniswap v3 SwapRouter02 on Robinhood Chain
export const FACTORY = '0x1f7d7550B1b028f7571E69A784071F0205FD2EfA'; // its factory (read from the router)
export const WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73'; // the router's WETH9

// Tokens Zero Lux knows, each confirmed on the chain by its own symbol and decimals, every one with a USDG pool.
export const KNOWN = {
  USDG: { name: 'Global Dollar', address: USDG, decimals: 6 },
  WETH: { name: 'Wrapped Ether', address: WETH, decimals: 18 },
  AAPL: { name: 'Apple', address: '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9', decimals: 18 },
  COIN: { name: 'Coinbase', address: '0x6330D8C3178a418788dF01a47479c0ce7CCF450b', decimals: 18 },
  GME: { name: 'GameStop', address: '0x1b0E319c6A659F002271B69dB8A7df2F911c153E', decimals: 18 },
  GOOGL: { name: 'Alphabet', address: '0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3', decimals: 18 },
  MSFT: { name: 'Microsoft', address: '0xe93237C50D904957Cf27E7B1133b510C669c2e74', decimals: 18 },
  MSTR: { name: 'Strategy', address: '0xec262a75e413fAfD0dF80480274532C79D42da09', decimals: 18 },
  NVDA: { name: 'NVIDIA', address: '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC', decimals: 18 },
  PLTR: { name: 'Palantir', address: '0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A', decimals: 18 },
  QQQ: { name: 'Nasdaq 100', address: '0xD5f3879160bc7c32ebb4dC785F8a4F505888de68', decimals: 18 },
  SPCX: { name: 'SpaceX', address: '0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa', decimals: 18 },
  SPY: { name: 'S&P 500', address: '0x117cc2133c37B721F49dE2A7a74833232B3B4C0C', decimals: 18 },
  TSLA: { name: 'Tesla', address: '0x322F0929c4625eD5bAd873c95208D54E1c003b2d', decimals: 18 },
};

export const ROUTER_ABI = parseAbi([
  'struct ExactInputSingleParams { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }',
  'struct ExactInputParams { bytes path; address recipient; uint256 amountIn; uint256 amountOutMinimum; }',
  'function exactInputSingle(ExactInputSingleParams params) payable returns (uint256 amountOut)',
  'function exactInput(ExactInputParams params) payable returns (uint256 amountOut)',
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable',
]);
