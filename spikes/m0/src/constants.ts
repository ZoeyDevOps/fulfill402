// Values under test in M0. The Base Sepolia asset matches the x402 SDK default
// asset table and the official x402 docs; see docs/evidence/compatibility.md.
export const BASE_SEPOLIA = "eip155:84532";
export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const BASE_MAINNET = "eip155:8453";
export const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
export const USDC_EIP712_DOMAIN = { name: "USDC", version: "2" } as const;
export const USDC_DECIMALS = 6;
// 0.01 test USDC in atomic units (docs/01_PRODUCT.md price candidate).
export const PRICE_ATOMIC = "10000";
export const MAX_TIMEOUT_SECONDS = 120;
