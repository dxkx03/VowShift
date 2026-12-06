// Sepolia deployment and method sources are linked in services/agent/README.md.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AbiCoder,
  Contract,
  dnsEncode,
  formatUnits,
  getAddress,
  hexlify,
  id,
  Interface,
  JsonRpcProvider,
  keccak256,
  namehash,
  NonceManager,
  randomBytes,
  Wallet,
  ZeroAddress,
  ZeroHash,
} from "ethers";
import { normalize } from "viem/ens";
import { stateRoot as base } from "../../scripts/evidence.mjs";
import { currentStudioUrl, projectSetting } from "../../packages/shared/config.mjs";
import { sharedFutureRfq, evaluateDiscoveredRfq } from "./ens-rfq.mjs";
import { discoverOffers, ensClient, recordKeys, resolveAgent } from "./discovery.mjs";

const deployed = {
  registrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  testUSDC: "0x240b0316df57887dbbe58b586508b19e633a14aa",
  factory: "0xda70306c98e97ece36f997a21368e53298572991",
  resolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  registryImpl: "0x0822d199699f0a9d378617817a1439663234a126",
};
const registrarAbi = [
  "function isAvailable(string) view returns(bool)",
  "function MIN_COMMITMENT_AGE() view returns(uint64)",
  "function getRegisterPrice(string,uint64,address) view returns(uint256 base,uint256 premium)",
  "function makeCommitment(string,address,bytes32,address,address,uint64,bytes32) pure returns(bytes32)",
  "function commit(bytes32)",
  "function register(string,address,bytes32,address,address,uint64,address,bytes32)",
];
const registryAbi = [
  "function initialize((address account,uint256 roleBitmap)[] grants)",
  "function register(string,address,address,address,uint256,uint64)",
  "function findOwner(string) view returns(address)",
  "function findExpiry(string) view returns(uint64)",
  "function setParent(address,string)",
  "function getParent() view returns(address,string)",
  "function getSubregistry(string) view returns(address)",
  "function getResolver(string) view returns(address)",
];
const resolverAbi = [
  "function initialize((address account,uint256 roleBitmap)[],bytes[])",
  "function setAddress(bytes,uint256,bytes)",
  "function setText(bytes,string,string)",
  "function multicall(bytes[])",
];
const factoryAbi = [
  "function deployProxy(address,uint256,bytes) returns(address)",
  "function predictProxyAddress(address,uint256) view returns(address)",
];
const erc20Abi = [
  "function balanceOf(address) view returns(uint256)",
  "function allowance(address,address) view returns(uint256)",
  "function approve(address,uint256)",
  "function mint(address,uint256)",
];

const keys = join(base, "keys");
const [action, label, configPath] = process.argv.slice(2),
  rpc = process.env.ENS_SEPOLIA_RPC_URL || process.env.SEPOLIA_RPC_URL;
if (
  !["quote", "provision", "publish", "change", "restore", "exercise", "verify"].includes(action) ||
  !/^[a-z0-9][a-z0-9-]{4,50}$/.test(label || "") ||
  !rpc
)
  throw Error(
    "Use namespace.mjs <quote|provision|publish|change|restore|exercise|verify> <project-label> [public-roles.json] with a Sepolia RPC",
  );
const provider = new JsonRpcProvider(rpc, 11155111, {
  staticNetwork: true,
  batchMaxCount: 1,
  cacheTimeout: -1,
});
provider.pollingInterval = 1500;
const duration = 31536000n,
  maxRent = 8100000n;
try {
  await execute();
} catch (error) {
  console.error("ENS operation failed:", error.reason || error.shortMessage || error.code || error.message);
  process.exitCode = 1;
} finally {
  provider.destroy();
}

async function execute() {
  if (BigInt(await provider.send("eth_chainId", [])) !== 11155111n) throw Error("Expected Ethereum Sepolia");
  await mkdir(keys, { recursive: true, mode: 0o700 });
  const adminPath = join(keys, "ens-admin.json");
  try {
    await readFile(adminPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const fresh = Wallet.createRandom();
    await writeFile(adminPath, JSON.stringify({ address: fresh.address, key: fresh.privateKey }), {
      mode: 0o600,
      flag: "wx",
    });
  }
  const wallet = new Wallet(JSON.parse(await readFile(adminPath, "utf8")).key, provider),
    owner = wallet.address;
  const admin = new NonceManager(wallet);
  const attach = (which, abi) => new Contract(which, abi, admin),
    reg = attach(deployed.registrar, registrarAbi),
    eth = attach(deployed.ethRegistry, registryAbi),
    f = attach(deployed.factory, factoryAbi),
    coin = attach(deployed.testUSDC, erc20Abi);
  const parent = normalize(label + ".eth"),
    amount = async () => {
      const { base, premium } = await reg.getRegisterPrice(label, duration, deployed.testUSDC);
      return base + premium;
    };
  const filename = join(base, "ens.json");
  let state;
  try {
    state = JSON.parse(await readFile(filename, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    state = { network: "Ethereum Sepolia", chainId: 11155111, parent, owner, transactions: [] };
  }
  if (state.parent !== parent || state.owner !== owner)
    throw Error("The ENS journal belongs to another namespace or admin");
  const save = async () => {
    await writeFile(filename + ".tmp", JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
    await rename(filename + ".tmp", filename);
  };
  const record = async (name, fn, { repeat = false } = {}) => {
    let item = state.transactions.findLast(
      (row) => row.step === name && row.status !== "reverted" && (!repeat || row.status === "pending"),
    );
    if (!item) {
      const tx = await fn();
      item = {
        step: name,
        hash: tx.hash,
        explorer: "https://sepolia.etherscan.io/tx/" + tx.hash,
        status: "pending",
      };
      state.transactions.push(item);
      await save();
    }
    const receipt = await provider.waitForTransaction(item.hash, 1, 150000);
    if (!receipt) throw Error("Pending transaction " + item.hash);
    item.status = receipt.status === 1 ? "confirmed" : "reverted";
    item.blockNumber = receipt.blockNumber;
    item.blockHash = receipt.blockHash;
    await save();
    if (receipt.status !== 1) throw Error("Reverted transaction " + item.hash);
    console.log(name, item.hash);
    return receipt;
  };
  if (action === "quote") {
    const available = await reg.isAvailable(label);
    console.log(
      JSON.stringify(
        {
          owner,
          parent,
          available,
          rentTestUSDC: available ? formatUnits(await amount(), 6) : null,
          commitmentSeconds: Number(await reg.MIN_COMMITMENT_AGE()),
        },
        null,
        2,
      ),
    );
    return;
  }
  const allRoles = BigInt("0x" + "1".repeat(64)),
    abi = AbiCoder.defaultAbiCoder();
  const registrySalt = keccak256(
    abi.encode(["bytes32", "bytes32", "uint256"], [id("UserRegistry"), namehash(parent), 0]),
  );
  const resolverSalt = keccak256(
    abi.encode(["bytes32", "address", "uint256"], [id("OwnedResolver"), owner, 0]),
  );
  const registryAddr = await f.predictProxyAddress(owner, registrySalt),
    resolverAddr = await f.predictProxyAddress(owner, resolverSalt);
  const child = attach(registryAddr, registryAbi),
    res = attach(resolverAddr, resolverAbi);
  if (action === "provision") {
    if ((await eth.findOwner(label)) !== owner && !(await reg.isAvailable(label)))
      throw Error("Name unavailable");
    const secretFile = join(keys, "ens-commit-" + label + ".json");
    let secret;
    try {
      secret = JSON.parse(await readFile(secretFile, "utf8")).secret;
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      secret = hexlify(randomBytes(32));
      await writeFile(secretFile, JSON.stringify({ secret }), { flag: "wx", mode: 0o600 });
    }
    const common = [label, owner, secret, registryAddr, resolverAddr, duration],
      commit = await reg.makeCommitment(...common, ZeroHash);
    const needsRegistration = (await eth.findOwner(label)) !== owner;
    let committed;
    if (needsRegistration) {
      if ((await amount()) > maxRent) throw Error("Quoted rent exceeds test-token cap");
      committed = await record("Commit namespace", () => reg.commit(commit));
    }
    for (const [step, target, implementation, salt, abi, params] of [
      [
        "Deploy namespace registry",
        registryAddr,
        deployed.registryImpl,
        registrySalt,
        registryAbi,
        [[[owner, allRoles]]],
      ],
      [
        "Deploy permissioned resolver",
        resolverAddr,
        deployed.resolverImpl,
        resolverSalt,
        resolverAbi,
        [[[owner, allRoles]], []],
      ],
    ]) {
      if ((await provider.getCode(target)) === "0x")
        await record(step, () =>
          f.deployProxy(implementation, salt, new Interface(abi).encodeFunctionData("initialize", params)),
        );
    }
    if (needsRegistration) {
      // Sepolia MockUSDC exposes a permissionless mint; the purchased asset has no real monetary value.
      const price = await amount();
      if (price > maxRent) throw Error("Rent cap exceeded");
      const funds = await coin.balanceOf(owner);
      if (funds < price) await record("Mint registration test USDC", () => coin.mint(owner, price - funds));
      if ((await coin.allowance(owner, deployed.registrar)) < price)
        await record("Approve registrar rent", () => coin.approve(deployed.registrar, price));
      const mature =
        (await provider.getBlock(committed.blockNumber)).timestamp + Number(await reg.MIN_COMMITMENT_AGE());
      while ((await provider.getBlock("latest")).timestamp < mature) await sleep(2500);
      await record("Register parent", () => reg.register(...common, deployed.testUSDC, ZeroHash));
      state.rent = {
        asset: deployed.testUSDC,
        unit: "test USDC",
        amount: formatUnits(price, 6),
        durationSeconds: Number(duration),
      };
    }
    if (
      (await eth.findOwner(label)) !== owner ||
      (await eth.getSubregistry(label)) !== registryAddr ||
      (await eth.getResolver(label)) !== resolverAddr
    )
      throw Error("Parent registry pointers do not match expected contracts");
    const [parentRegistry, parentLabel] = await child.getParent();
    if (getAddress(parentRegistry) !== getAddress(deployed.ethRegistry) || parentLabel !== label)
      await record("Attach child registry to parent", () => child.setParent(deployed.ethRegistry, label));
    const expires = await eth.findExpiry(label);
    for (const role of ["provider", "verifier"]) {
      if ((await child.findOwner(role)) === ZeroAddress)
        await record("Register " + role + " subname", () =>
          child.register(role, owner, ZeroAddress, resolverAddr, 0, expires),
        );
      if ((await child.findOwner(role)) !== owner || (await child.getResolver(role)) !== resolverAddr)
        throw Error("Subname ownership mismatch");
    }
    state.registry = registryAddr;
    state.resolver = resolverAddr;
    state.expiresAt = String(expires);
    await save();
    return;
  }
  if ((await eth.findOwner(label)) !== owner || (await child.findOwner("provider")) !== owner)
    throw Error("Provision namespace first");
  const roles = configPath ? JSON.parse(await readFile(configPath, "utf8")) : null;
  const resolveCurrent = async () =>
    Object.fromEntries(
      await Promise.all(
        ["provider", "verifier"].map(async (role) => [
          role,
          await resolveAgent(ensClient(rpc), role + "." + parent, role),
        ]),
      ),
    );
  if (action === "publish") {
    const calls = [];
    for (const role of ["provider", "verifier"]) {
      const identity = { ...roles[role], role },
        name = dnsEncode(role + "." + parent);
      if (
        new URL(identity.endpoint).protocol !== "https:" ||
        !identity.capabilities ||
        !identity.payment ||
        getAddress(identity.address) === ZeroAddress
      )
        throw Error("Incomplete public identity");
      calls.push(res.interface.encodeFunctionData("setAddress", [name, 60, identity.address]));
      for (const [field, key] of Object.entries(recordKeys))
        if (identity[field])
          calls.push(res.interface.encodeFunctionData("setText", [name, key, identity[field]]));
    }
    await record("Publish identities " + id(JSON.stringify(roles)).slice(2, 14), () => res.multicall(calls));
    state.identities = await resolveCurrent();
    for (const role of ["provider", "verifier"])
      if (
        state.identities[role].address !== getAddress(roles[role].address) ||
        state.identities[role].records.endpoint !== roles[role].endpoint
      )
        throw Error("Identity resolution mismatch");
  } else if (["change", "restore", "exercise"].includes(action)) {
    const canonical = roles.provider.endpoint,
      alternate = roles.provider.alternateEndpoint;
    if ([canonical, alternate].some((value) => new URL(value).protocol !== "https:") || canonical === alternate)
      throw Error("Expected distinct working HTTPS provider URLs");
    const catalogAt = async (endpoint) => {
      const result = await fetch(currentStudioUrl(endpoint).replace(/\/$/, "") + "/offers", {
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (!result.ok) throw Error("Resolved provider catalog unavailable");
      const data = await result.json();
      if (!Array.isArray(data.candidates)) throw Error("Expected public signed-offer catalog");
      return data.candidates.length;
    };
    const runId = projectSetting("RUN_ID");
    const scenario = runId
      ? await sharedFutureRfq(base, runId, [canonical, alternate])
      : null;
    const discovered = async (expected) => {
      const observed = await discoverOffers({
        client: ensClient(rpc),
        providerName: "provider." + parent,
        verifierName: "verifier." + parent,
      });
      if (observed.identities.provider.records.endpoint !== expected)
        throw Error("Fresh discovery returned an unexpected provider");
      return {
        ...observed.identities.provider,
        discoveredCatalog: currentStudioUrl(expected) + "/offers",
        candidateCount: observed.candidates.length,
        ...(scenario ? { rfq: await evaluateDiscoveredRfq(scenario, rpc, parent, expected) } : {}),
        offers: observed.candidates.map((c) => ({
          slotId: String(c.slotId),
          termsHash: c.termsHash,
          dealId: c.dealId,
        })),
      };
    };
    const setEndpoint = async (changed) => {
      const url = changed ? alternate : canonical;
      // A resolver read can fail even after a successful write. The restoration
      // path submits the canonical value in that situation.
      let current;
      try {
        current = await resolveCurrent();
      } catch (error) {
        if (changed) throw error;
      }
      if (current?.provider.records.endpoint !== url) {
        if (changed) {
          state.changedRecord = { before: await discovered(canonical) };
          await save();
        }
        await record(
          (changed ? "Change provider endpoint " : "Restore provider endpoint ") + id(url).slice(2, 14),
          () => res.setText(dnsEncode("provider." + parent), recordKeys.endpoint, url),
          { repeat: true },
        );
      }
      state.identities = await resolveCurrent();
      if (state.identities.provider.records.endpoint !== url)
        throw Error("Changed record not visible through Universal Resolver");
      state.changedRecord ??= {};
      state.changedRecord[changed ? "after" : "restored"] = await discovered(url);
      await save();
    };
    if (action === "exercise") {
      const counts = await Promise.all([catalogAt(canonical), catalogAt(alternate)]);
      if (counts.some((n) => n === 0)) throw Error("Waiting for funded offers on both provider catalogs");

      try {
        await setEndpoint(true);
      } finally {
        await setEndpoint(false);
      }
      if (scenario) {
        const { before, after, restored } = state.changedRecord;
        if (
          before.rfq.selected.dealId === after.rfq.selected.dealId ||
          before.rfq.selected.dealId !== restored.rfq.selected.dealId
        )
          throw new Error(
            "Expected a different selected offer after change and the original selection after restoration",
          );
        const proof = {
          namespace: parent,
          runId: scenario.runId,
          changedRecord: state.changedRecord,
          transactions: state.transactions.filter(
            (t) =>
              t.step.startsWith("Change provider endpoint") || t.step.startsWith("Restore provider endpoint"),
          ),
        };
        const phase = (observed) => {
          const { slotId, dealId, termsHash, price, bond } = observed.rfq.selected;
          return {
            endpoint: observed.records.endpoint,
            resolverBlock: observed.rfq.resolverBlock,
            slotId,
            dealId,
            termsHash,
            price,
            bond,
          };
        };
        const confirmed = (step) => {
          const tx = proof.transactions.findLast(
            (row) => row.status === "confirmed" && row.step.startsWith(step),
          );
          if (!tx) throw new Error("Missing confirmed resolver transaction");
          return tx.hash;
        };
        const projection = {
          runId: scenario.runId,
          namespace: parent,
          market: scenario.marketAddress,
          before: phase(before),
          after: phase(after),
          restored: phase(restored),
          changeTransaction: confirmed("Change provider endpoint"),
          restoreTransaction: confirmed("Restore provider endpoint"),
        };
        for (const [name, output] of [
          ["ens-rfq", proof],
          ["discovery", projection],
        ]) {
          const target = join(base, name + ".json");
          await writeFile(target + ".tmp", JSON.stringify(output, null, 2) + "\n", { mode: 0o600 });
          await rename(target + ".tmp", target);
        }
      }
    } else {
      await setEndpoint(action === "change");
    }
  } else {
    state.identities = await resolveCurrent();
  }
  await save();
  console.log(JSON.stringify(state.identities, null, 2));
}
