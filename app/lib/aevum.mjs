// Shared Aevum testnet config (no secrets here).
import { defineChain, parseAbi } from "viem";
export const aevum = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
  blockExplorers: { default: { name: "QDay Explorer", url: "https://explorer-test.qday.info" } },
});
export const EXPLORER = "https://explorer-test.qday.info";
export const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
// v2 (Nov 30, 2026): adds gasless take-back (recallWithSig) and ERC-8004 identity links.
// v1 (registry 0xc04fc6C8..., ConfirmPay 0xf3aFB7F0...) stays on chain; see docs/EVIDENCE.md.
export const IDENTITY = "0x55319Ee7748f234C58ebC5EB69406Cad733C82a1";
export const REGISTRY = "0x8E83419D8A57410e22dD30310937Ffa3f7D023bd";
export const CONFIRMPAY = "0x54Fc0DA79Eb0ada1e0EE7917DBEa23E2B2708674";
export const DEPLOY_BLOCK = 4539633n;
export const tokenAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function allowance(address,address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
  "function authorizationState(address,bytes32) view returns (bool)",
]);
// EIP-712 domain of tUSD8 (per official starter kit): name "tUSD8", version "2".
export const tusd8Domain = { name: "tUSD8", version: "2", chainId: 44005, verifyingContract: TUSD8 };
export const receiveAuthTypes = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};
export const txLink = (h) => `${EXPLORER}/tx/${h}`;
export const addrLink = (a) => `${EXPLORER}/address/${a}`;
// EIP-712 for gasless take-back (ConfirmPay.recallWithSig).
export const confirmPayDomain = { name: "ConfirmPay", version: "1", chainId: 44005, verifyingContract: CONFIRMPAY };
export const recallTypes = { Recall: [{ name: "id", type: "bytes32" }, { name: "deadline", type: "uint256" }] };
