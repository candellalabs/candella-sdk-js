import { createHmac, createHash } from "node:crypto";

/**
 * Candella Copytrade SDK.
 *
 * Minimal surface: startSession(), signal() / signalOption(), endSession().
 * Zero runtime dependencies: signing uses node:crypto, transport uses the
 * global fetch (Node >= 18). You describe only the trade; identity (which lead,
 * which account) is attached server-side from your API key.
 */

const DEFAULT_BASE_URL = "https://candella.dev";

export type Side = "buy" | "sell" | "bto" | "stc" | "BUY" | "SELL" | "BTO" | "STC";

export interface CopytradeOptions {
  apiKey: string;
  secret: string;
  strategyId: string;
  /** Override the API base URL (tests / self-host). Defaults to candella.dev. */
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Defaults to 10s. */
  timeoutMs?: number;
}

export interface SignalOptions {
  /** Stable, deterministic id for idempotent retries. Derived from the signal
   *  content if omitted. Never pass a random value. */
  signalId?: string;
  /** Unix seconds of when the algo fired. Defaults to now. */
  emittedAt?: number;
}

export interface OptionLeg {
  /** "YYYY-MM-DD" */
  expiry: string;
  strike: number;
  right: "C" | "P" | "c" | "p";
}

export class CopytradeError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`${status} ${body}`);
    this.name = "CopytradeError";
  }
}

/**
 * The signing primitive, shared across every Candella SDK and the server:
 * lowercase-hex HMAC-SHA256 over `${ts}.${raw}` with the secret as UTF-8 bytes.
 * Pinned by a cross-language golden vector in the tests so no implementation
 * can silently drift from the server's verifier.
 */
export function sign(secret: string, ts: string, raw: string): string {
  return createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
}

/**
 * Compact JSON with lexicographically sorted keys, matching the documented
 * canonical form. The exact bytes returned here are what we both sign and send.
 */
export function canonicalJSON(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const parts = Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJSON(obj[k])}`);
  return `{${parts.join(",")}}`;
}

function contentId(strategy: string, trade: Record<string, unknown>, tsSec: number): string {
  // Deterministic per (strategy, trade, ~second) so identical re-sends collapse
  // on the server's idempotency keys instead of double-firing real orders.
  const payload = canonicalJSON([strategy, trade, Math.round(tsSec * 1000) / 1000]);
  return createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

function iso(tsSec: number): string {
  return new Date(tsSec * 1000).toISOString();
}

export class Copytrade {
  private readonly key: string;
  private readonly secret: string;
  private readonly strategy: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(opts: CopytradeOptions) {
    if (!opts.apiKey || !opts.secret || !opts.strategyId) {
      throw new Error("apiKey, secret, and strategyId are required");
    }
    this.key = opts.apiKey;
    this.secret = opts.secret;
    this.strategy = opts.strategyId;
    this.baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  /** Arms live execution. Fan-out only happens while a session is active. */
  startSession(): Promise<unknown> {
    return this.post("/api/sessions/algo-start", { strategyId: this.strategy });
  }

  endSession(): Promise<unknown> {
    return this.post("/api/sessions/algo-end", { strategyId: this.strategy });
  }

  /** Emit a stock signal next to your own broker order. */
  signal(
    symbol: string,
    side: Side,
    quantity: number,
    price: number,
    opts: SignalOptions = {},
  ): Promise<unknown> {
    return this.emit(
      { symbol: symbol.toUpperCase(), assetType: "stock", side: side.toUpperCase(), quantity, price },
      opts,
    );
  }

  /** Emit an option signal with canonical OCC fields (broker-neutral). */
  signalOption(
    underlying: string,
    side: Side,
    quantity: number,
    price: number,
    leg: OptionLeg,
    opts: SignalOptions = {},
  ): Promise<unknown> {
    const u = underlying.toUpperCase();
    return this.emit(
      {
        symbol: u,
        assetType: "option",
        side: side.toUpperCase(),
        quantity,
        price,
        optionLeg: { underlying: u, expiry: leg.expiry, strike: leg.strike, right: leg.right.toUpperCase() },
      },
      opts,
    );
  }

  private emit(trade: Record<string, unknown>, opts: SignalOptions): Promise<unknown> {
    const tsSec = opts.emittedAt ?? Date.now() / 1000;
    const body = {
      strategyId: this.strategy,
      signalId: opts.signalId ?? contentId(this.strategy, trade, tsSec),
      emittedAt: iso(tsSec),
      ...trade,
    };
    return this.post("/api/ingest/algo-signal", body);
  }

  private async post(path: string, body: Record<string, unknown>): Promise<unknown> {
    const raw = canonicalJSON(body);
    const ts = String(Date.now());
    const signature = sign(this.secret, ts, raw);
    const resp = await fetch(this.baseUrl + path, {
      method: "POST",
      body: raw,
      headers: {
        "Content-Type": "application/json",
        "X-Candella-Key": this.key,
        "X-Candella-Timestamp": ts,
        "X-Candella-Signature": signature,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) throw new CopytradeError(resp.status, await resp.text());
    return resp.json();
  }
}
