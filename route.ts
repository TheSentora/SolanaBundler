import { NextRequest } from "next/server";
import {
  Connection, Keypair, PublicKey, ComputeBudgetProgram,
  TransactionMessage, VersionedTransaction, LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddress, createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction, getMint,
} from "@solana/spl-token";
import bs58 from "bs58";
import { addClient, removeClient } from "@/lib/logger";

export const dynamic = "force-dynamic";

const RPC_URL = process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL || "";
const JUP_ULTRA_ORDER = "https://api.jup.ag/ultra/v1/order";
const JUP_ULTRA_EXEC = "https://api.jup.ag/ultra/v1/execute";
const JUP_API_KEY = process.env.JUP_API_KEY || "";
const WSOL = "So11111111111111111111111111111111111111112";

function kpFromBase58(secret: string): Keypair {
  const bytes = bs58.decode(secret.trim());
  if (bytes.length !== 64) throw new Error(`Invalid key length: ${bytes.length}`);
  return Keypair.fromSecretKey(bytes);
}

async function sendV0Tx(payer: Keypair, connection: Connection, ixs: any[], blockhash: string) {
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: ixs,
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([payer]);
  const sig = await connection.sendTransaction(tx, { skipPreflight: false, maxRetries: 3 });
  await connection.confirmTransaction(sig, "confirmed");
  return sig;
}

async function handleSell(
  log: (msg: string) => void,
  controller: ReadableStreamDefaultController<Uint8Array>,
  { masterKey, altKeys, tokenMint, slippageBps, priorityMicrolamports }: any
) {
  const connection = new Connection(RPC_URL, "confirmed");
  const master = kpFromBase58(masterKey);
  const alts = (altKeys as string[]).map((k, i) => {
    try { return kpFromBase58(k); }
    catch (e: any) { throw new Error(`Alt #${i + 1} invalid key: ${e.message}`); }
  });

  const seen = new Set<string>();
  const uniqueAlts = alts.filter(kp => {
    const pk = kp.publicKey.toBase58();
    if (seen.has(pk)) return false;
    seen.add(pk); return true;
  });

  log(`Master: ${master.publicKey.toBase58()}`);
  log(`ALTs: ${uniqueAlts.length}`);

  const inputMint = new PublicKey(tokenMint.trim());
  const outputMint = new PublicKey(WSOL);
  const priority = Number(priorityMicrolamports || 0);
  const slippage = Number(slippageBps || 100);

  const masterAta = await getAssociatedTokenAddress(inputMint, master.publicKey);
  try {
    const ixs: any[] = [createAssociatedTokenAccountIdempotentInstruction(master.publicKey, masterAta, master.publicKey, inputMint)];
    if (priority > 0) ixs.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority }));
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    await sendV0Tx(master, connection, ixs, blockhash);
    log(`Master ATA ready: ${masterAta.toBase58()}`);
  } catch {
    log(`Master ATA already exists`);
  }

  const mintInfo = await getMint(connection, inputMint);
  const decimals = mintInfo.decimals;

  log("Collecting from ALTs in parallel...");
  const { blockhash: collectBlockhash } = await connection.getLatestBlockhash("confirmed");
  let collected = BigInt(0);

  const results = await Promise.allSettled(uniqueAlts.map(async (alt, i) => {
    const altAta = await getAssociatedTokenAddress(inputMint, alt.publicKey);
    const accInfo = await connection.getAccountInfo(altAta);
    if (!accInfo) { log(`Alt #${i + 1}: no ATA, skip`); return BigInt(0); }

    const bal = await connection.getTokenAccountBalance(altAta);
    const raw = BigInt(bal.value.amount);
    if (raw === BigInt(0)) { log(`Alt #${i + 1}: zero balance, skip`); return BigInt(0); }

    const ixs: any[] = [createTransferInstruction(altAta, masterAta, alt.publicKey, raw)];
    if (priority > 0) ixs.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority }));

    const sig = await sendV0Tx(alt, connection, ixs, collectBlockhash);
    log(`Alt #${i + 1}: sent ${Number(raw) / 10 ** decimals} tokens → master | ${sig}`);
    return raw;
  }));

  for (const r of results) {
    if (r.status === "fulfilled") collected += r.value;
    else log(`Alt ERROR: ${r.reason?.message || r.reason}`);
  }

  await new Promise(r => setTimeout(r, 2000));

  const freshBal = await connection.getTokenAccountBalance(masterAta).catch(() => null);
  const sellAmount = freshBal ? BigInt(freshBal.value.amount) : collected;

  if (sellAmount === BigInt(0)) {
    log("Nothing to sell. Done.");
    return;
  }

  log(`Selling ${Number(sellAmount) / 10 ** decimals} tokens via Jupiter Ultra...`);

  const orderUrl = new URL(JUP_ULTRA_ORDER);
  orderUrl.searchParams.set("inputMint", inputMint.toBase58());
  orderUrl.searchParams.set("outputMint", outputMint.toBase58());
  orderUrl.searchParams.set("amount", sellAmount.toString());
  orderUrl.searchParams.set("slippageBps", String(slippage));
  orderUrl.searchParams.set("taker", master.publicKey.toBase58());

  const orderRes = await fetch(orderUrl.toString(), {
    headers: JUP_API_KEY ? { "x-api-key": JUP_API_KEY } : {},
  });
  if (!orderRes.ok) throw new Error(`Jupiter order failed: ${orderRes.status}`);
  const order = await orderRes.json();
  if (!order?.transaction) throw new Error("No transaction in order response");

  const swapTx = VersionedTransaction.deserialize(Buffer.from(order.transaction, "base64"));
  swapTx.sign([master]);
  const signedB64 = Buffer.from(swapTx.serialize()).toString("base64");

  const execRes = await fetch(JUP_ULTRA_EXEC, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(JUP_API_KEY ? { "x-api-key": JUP_API_KEY } : {}) },
    body: JSON.stringify({ signedTransaction: signedB64, requestId: order.requestId }),
  });
  const result = await execRes.json();
  if (!result?.signature) throw new Error(`Execute failed: ${JSON.stringify(result)}`);

  log(`✅ Sold! Tx: https://solscan.io/tx/${result.signature}`);
  const lam = await connection.getBalance(master.publicKey);
  log(`Master SOL balance: ${(lam / 1e9).toFixed(4)} SOL`);
  log("All done.");
}

async function handleBuy(
  log: (msg: string) => void,
  { altKeys, tokenMint, solAmountPerWallet, slippageBps }: any
) {
  const connection = new Connection(RPC_URL, "confirmed");
  const alts = (altKeys as string[]).map((k, i) => {
    try { return kpFromBase58(k); }
    catch (e: any) { throw new Error(`Wallet #${i + 1} invalid key: ${e.message}`); }
  });

  const seen = new Set<string>();
  const uniqueAlts = alts.filter(kp => {
    const pk = kp.publicKey.toBase58();
    if (seen.has(pk)) return false;
    seen.add(pk); return true;
  });

  const inputMint = new PublicKey(WSOL);
  const outputMint = new PublicKey(tokenMint.trim());
  const slippage = Number(slippageBps || 100);
  const lamportsPerWallet = Math.floor(Number(solAmountPerWallet) * LAMPORTS_PER_SOL);

  log(`Buying ${tokenMint} with ${uniqueAlts.length} wallets (${solAmountPerWallet} SOL each)`);

  const results = await Promise.allSettled(uniqueAlts.map(async (wallet, i) => {
    const tag = `Wallet #${i + 1}`;
    const pub = wallet.publicKey.toBase58();

    const bal = await connection.getBalance(wallet.publicKey);
    if (bal < lamportsPerWallet + 10_000_000) {
      log(`${tag}: insufficient SOL (${(bal / LAMPORTS_PER_SOL).toFixed(4)} SOL) — skip`);
      return;
    }

    const orderUrl = new URL(JUP_ULTRA_ORDER);
    orderUrl.searchParams.set("inputMint", inputMint.toBase58());
    orderUrl.searchParams.set("outputMint", outputMint.toBase58());
    orderUrl.searchParams.set("amount", lamportsPerWallet.toString());
    orderUrl.searchParams.set("slippageBps", String(slippage));
    orderUrl.searchParams.set("taker", pub);

    const orderRes = await fetch(orderUrl.toString(), {
      headers: JUP_API_KEY ? { "x-api-key": JUP_API_KEY } : {},
    });
    if (!orderRes.ok) {
      const body = await orderRes.text().catch(() => "");
      throw new Error(`${tag}: Jupiter order failed ${orderRes.status} — ${body}`);
    }
    const order = await orderRes.json();
    if (!order?.transaction) throw new Error(`${tag}: no tx in order response`);

    const swapTx = VersionedTransaction.deserialize(Buffer.from(order.transaction, "base64"));
    swapTx.sign([wallet]);
    const signedB64 = Buffer.from(swapTx.serialize()).toString("base64");

    const execRes = await fetch(JUP_ULTRA_EXEC, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(JUP_API_KEY ? { "x-api-key": JUP_API_KEY } : {}) },
      body: JSON.stringify({ signedTransaction: signedB64, requestId: order.requestId }),
    });
    const result = await execRes.json();
    if (!result?.signature) throw new Error(`${tag}: execute failed — ${JSON.stringify(result)}`);

    log(`✅ ${tag}: bought | ${solAmountPerWallet} SOL → token | tx: ${result.signature}`);
  }));

  let success = 0, fail = 0;
  for (const r of results) {
    if (r.status === "fulfilled") success++;
    else { fail++; log(`❌ ${r.reason?.message || r.reason}`); }
  }

  log(`Done. ${success} succeeded, ${fail} failed.`);
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { mode } = body; // "buy" or "sell"

  if (mode === "buy") {
    if (!body.altKeys?.length || !body.tokenMint || !body.solAmountPerWallet) {
      return new Response(JSON.stringify({ error: "Missing params" }), { status: 400 });
    }
  } else {
    if (!body.masterKey || !body.altKeys?.length || !body.tokenMint) {
      return new Response(JSON.stringify({ error: "Missing params" }), { status: 400 });
    }
  }

  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream({ start(c) { controller = c; } });

  const log = (msg: string) => {
    const line = `${new Date().toLocaleTimeString()} — ${msg}`;
    try { controller.enqueue(new TextEncoder().encode(`data: ${line}\n\n`)); } catch {}
    console.log(line);
  };

  (async () => {
    try {
      if (mode === "buy") {
        await handleBuy(log, body);
      } else {
        await handleSell(log, controller, body);
      }
    } catch (e: any) {
      log(`❌ Error: ${e.message}`);
    }

    try { controller.enqueue(new TextEncoder().encode("data: __DONE__\n\n")); } catch {}
    try { controller.close(); } catch {}
  })();

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}