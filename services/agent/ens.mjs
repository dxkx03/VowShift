import { readFile } from "node:fs/promises";
import { Contract, dnsEncode, getAddress, JsonRpcProvider, Wallet, ZeroAddress } from "ethers";
import { normalize } from "viem/ens";
import { ensClient, recordKeys, resolveAgent } from "./discovery.mjs";

// Sepolia ENSv2 RootRegistry from the ENS deployment catalog.
const root = "0xb458d6a3a77919449d03e7a6903c26827c1ec43f";
const registryAbi = [
  "function getSubregistry(string label) view returns(address)",
  "function getResolver(string label) view returns(address)",
  "function findOwner(string label) view returns(address)",
  "function register(string label,address owner,address child,address resolver,uint256 roles,uint64 expiry) returns(uint256)",
];
const resolverAbi = [
  "function setAddress(bytes name,uint256 coinType,bytes addressBytes)",
  "function setText(bytes name,string key,string value)",
];
const rpc = process.env.ENS_SEPOLIA_RPC_URL;
const [mode, ...args] = process.argv.slice(2);
if (mode === "resolve") {
  console.log(JSON.stringify(await resolveAgent(ensClient(rpc), args[0], args[1]), null, 2));
} else if (mode === "publish") {
  const config = JSON.parse(await readFile(args[0], "utf8"));
  const rpcProvider = new JsonRpcProvider(rpc);
  if (!rpc || (await rpcProvider.getNetwork()).chainId !== 11155111n)
    throw new Error("Expected Ethereum Sepolia");
  const signer = new Wallet(process.env.ENS_OPERATOR_PRIVATE_KEY, rpcProvider);
  const name = normalize(config.name),
    [label, ...ancestors] = name.split(".");
  if (ancestors.length < 2 || ancestors.at(-1) !== "eth")
    throw new Error("Expected a subname of the project .eth parent");
  if (
    !["provider", "verifier"].includes(config.role) ||
    !config.capabilities ||
    !config.payment ||
    new URL(config.endpoint).protocol !== "https:"
  )
    throw new Error("Check role, capabilities, payment preferences and HTTPS endpoint");
  let registry = new Contract(root, registryAbi, signer);
  for (const ancestor of ancestors.reverse()) {
    const child = await registry.getSubregistry(ancestor);
    if (child === ZeroAddress) throw new Error("Attach an owned subregistry to the parent namespace first");
    registry = new Contract(child, registryAbi, signer);
  }
  const owner = await registry.findOwner(label),
    resolver = getAddress(config.resolver),
    identity = getAddress(config.address);
  if (identity === ZeroAddress || (await rpcProvider.getCode(resolver)) === "0x")
    throw new Error("Expected an agent address and deployed permissioned resolver");
  if (owner === ZeroAddress) {
    const expiry = BigInt(config.expiry);
    if (expiry <= BigInt((await rpcProvider.getBlock("latest")).timestamp))
      throw new Error("Expected a future expiry");
    const receipt = await (
      await registry.register(label, signer.address, ZeroAddress, resolver, 0n, expiry)
    ).wait();
    console.log("Registered", name, receipt.hash);
  } else if (owner !== signer.address || (await registry.getResolver(label)) !== resolver) {
    throw new Error("Existing subname has a different owner or resolver");
  }
  const contract = new Contract(resolver, resolverAbi, signer),
    dnsName = dnsEncode(name);
  console.log("Address record", (await (await contract.setAddress(dnsName, 60, identity)).wait()).hash);
  for (const [field, key] of Object.entries(recordKeys)) {
    if (config[field] === undefined) continue;
    console.log(key, (await (await contract.setText(dnsName, key, String(config[field]))).wait()).hash);
  }
  console.log(JSON.stringify(await resolveAgent(ensClient(rpc), name, config.role), null, 2));
} else {
  throw new Error("Use ens.mjs resolve <name> <provider|verifier> or publish <identity.json>");
}
