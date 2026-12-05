// Minimal OAuth 2.1 authorization server for the MCP endpoint (Gemini custom connector).
// Public clients + PKCE(S256), dynamic client registration (RFC 7591), refresh-token rotation.
// State lives in the SESSION KV under the "oauth:" prefix. Owner approval = OWNER_SECRET passphrase.
import { Hono } from "hono";
import type { Env } from "./eclass";

export type OEnv = Env & { OWNER_SECRET?: string };
type KV = Env["SESSION"];

const enc = new TextEncoder();
const b64u = (buf: ArrayBuffer | Uint8Array) => {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const rand = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s: string) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const safeEq = async (a: string, b: string) => (await sha256(a)) === (await sha256(b)) && a.length === b.length;

const ACCESS_TTL = 3600;
const REFRESH_TTL = 60 * 60 * 24 * 30;
const CODE_TTL = 600;

type Client = { redirect_uris: string[]; secret_hash?: string; name?: string };

function redirectOk(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === "https:") return true;
    return x.protocol === "http:" && (x.hostname === "localhost" || x.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

async function getJ<T>(kv: KV, k: string): Promise<T | null> {
  const v = await kv.get(k);
  return v ? (JSON.parse(v) as T) : null;
}
const putJ = (kv: KV, k: string, v: unknown, ttl?: number) =>
  kv.put(k, JSON.stringify(v), ttl ? { expirationTtl: ttl } : undefined);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const origin = (c: { req: { url: string } }) => new URL(c.req.url).origin;

export async function validAccessToken(env: OEnv, token: string): Promise<boolean> {
  const rec = await getJ<{ exp: number }>(env.SESSION, "oauth:at:" + (await sha256(token)));
  return !!rec && rec.exp > Date.now() / 1000;
}

export function wwwAuthenticate(url: string): string {
  return `Bearer resource_metadata="${new URL(url).origin}/.well-known/oauth-protected-resource"`;
}

export const oauth = new Hono<{ Bindings: OEnv }>();

const prm = (c: any) =>
  c.json({
    resource: origin(c) + "/mcp",
    authorization_servers: [origin(c)],
    bearer_methods_supported: ["header"],
  });
oauth.get("/.well-known/oauth-protected-resource", prm);
oauth.get("/.well-known/oauth-protected-resource/mcp", prm);

const asm = (c: any) =>
  c.json({
    issuer: origin(c),
    authorization_endpoint: origin(c) + "/authorize",
    token_endpoint: origin(c) + "/token",
    registration_endpoint: origin(c) + "/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: ["mcp"],
  });
oauth.get("/.well-known/oauth-authorization-server", asm);
oauth.get("/.well-known/oauth-authorization-server/mcp", asm);
oauth.get("/.well-known/openid-configuration", asm);

oauth.post("/register", async (c) => {
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_client_metadata" }, 400);
  }
  const uris: unknown = body?.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === "string" && redirectOk(u)))
    return c.json({ error: "invalid_redirect_uri" }, 400);
  const client_id = rand(16);
  const method = typeof body.token_endpoint_auth_method === "string" ? body.token_endpoint_auth_method : "none";
  const rec: Client = { redirect_uris: uris as string[], name: String(body.client_name ?? "").slice(0, 100) };
  const out: Record<string, unknown> = {
    client_id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  if (method === "client_secret_post" || method === "client_secret_basic") {
    const secret = rand(32);
    rec.secret_hash = await sha256(secret);
    out.client_secret = secret;
    out.client_secret_expires_at = 0;
    out.token_endpoint_auth_method = method;
  }
  await putJ(c.env.SESSION, "oauth:client:" + client_id, rec, 60 * 60 * 24 * 90);
  return c.json(out, 201);
});

async function checkAuthzParams(c: any, p: Record<string, string>) {
  const client = await getJ<Client>(c.env.SESSION, "oauth:client:" + (p.client_id ?? ""));
  if (!client || !client.redirect_uris.includes(p.redirect_uri ?? "")) return { fatal: "unknown client or redirect_uri" } as const;
  const bounce = (error: string) => {
    const u = new URL(p.redirect_uri);
    u.searchParams.set("error", error);
    if (p.state) u.searchParams.set("state", p.state);
    return { redirect: u.toString() } as const;
  };
  if (p.response_type !== "code") return bounce("unsupported_response_type");
  if (!p.code_challenge || p.code_challenge_method !== "S256") return bounce("invalid_request");
  return { client } as const;
}

const FIELDS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope"];

function page(p: Record<string, string>, msg = "") {
  const hidden = FIELDS.map((f) => `<input type="hidden" name="${f}" value="${esc(p[f] ?? "")}">`).join("");
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>eClass MCP</title>
<body style="font-family:system-ui;max-width:380px;margin:12vh auto;padding:0 16px"><h3>eClass MCP 연결 승인</h3>
<p>이 앱이 eClass MCP에 접근하도록 허용하려면 소유자 암호를 입력하세요.</p>${msg ? `<p style="color:#b00">${esc(msg)}</p>` : ""}
<form method="post" action="/authorize">${hidden}<input type="password" name="passphrase" autofocus required style="width:100%;padding:8px;font-size:16px"><button style="margin-top:12px;padding:8px 16px;font-size:16px">승인</button></form></body>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" } },
  );
}

oauth.get("/authorize", async (c) => {
  const p = c.req.query() as Record<string, string>;
  const r = await checkAuthzParams(c, p);
  if ("fatal" in r) return c.text(String((r as { fatal: string }).fatal), 400);
  if ("redirect" in r) return c.redirect((r as { redirect: string }).redirect, 302);
  return page(p);
});

oauth.post("/authorize", async (c) => {
  const form = await c.req.parseBody();
  const p: Record<string, string> = {};
  for (const f of FIELDS) p[f] = String(form[f] ?? "");
  const r = await checkAuthzParams(c, p);
  if ("fatal" in r) return c.text(String((r as { fatal: string }).fatal), 400);
  if ("redirect" in r) return c.redirect((r as { redirect: string }).redirect, 302);

  // brute-force brake: 5 failures per 15 minutes, globally
  const failKey = "oauth:fail";
  const fails = Number((await c.env.SESSION.get(failKey)) ?? "0");
  if (fails >= 5) return page(p, "시도가 너무 많습니다. 잠시 후 다시 시도하세요.");
  const secret = c.env.OWNER_SECRET;
  const pass = String(form.passphrase ?? "");
  if (!secret || !(await safeEq(pass, secret))) {
    await c.env.SESSION.put(failKey, String(fails + 1), { expirationTtl: 900 });
    return page(p, "암호가 맞지 않습니다.");
  }
  const code = rand(32);
  await putJ(
    c.env.SESSION,
    "oauth:code:" + (await sha256(code)),
    { client_id: p.client_id, redirect_uri: p.redirect_uri, challenge: p.code_challenge },
    CODE_TTL,
  );
  const u = new URL(p.redirect_uri);
  u.searchParams.set("code", code);
  if (p.state) u.searchParams.set("state", p.state);
  return c.redirect(u.toString(), 302);
});

async function issue(env: OEnv, client_id: string) {
  const at = rand(32);
  const rt = rand(32);
  const now = Math.floor(Date.now() / 1000);
  await putJ(env.SESSION, "oauth:at:" + (await sha256(at)), { client_id, exp: now + ACCESS_TTL }, ACCESS_TTL + 60);
  await putJ(env.SESSION, "oauth:rt:" + (await sha256(rt)), { client_id }, REFRESH_TTL);
  return { access_token: at, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: rt, scope: "mcp" };
}

oauth.post("/token", async (c) => {
  const form = await c.req.parseBody();
  const g = (k: string) => String(form[k] ?? "");
  const err = (error: string, status = 400) =>
    c.json({ error }, status as 400, { "cache-control": "no-store" });

  let client_id = g("client_id");
  let secret = g("client_secret");
  const basic = c.req.header("authorization");
  if (basic?.startsWith("Basic ")) {
    try {
      const [id, ...rest] = atob(basic.slice(6)).split(":");
      client_id = decodeURIComponent(id);
      secret = decodeURIComponent(rest.join(":"));
    } catch {
      return err("invalid_client", 401);
    }
  }
  const client = await getJ<Client>(c.env.SESSION, "oauth:client:" + client_id);
  if (!client) return err("invalid_client", 401);
  if (client.secret_hash && (await sha256(secret)) !== client.secret_hash) return err("invalid_client", 401);

  const gt = g("grant_type");
  if (gt === "authorization_code") {
    const key = "oauth:code:" + (await sha256(g("code")));
    const rec = await getJ<{ client_id: string; redirect_uri: string; challenge: string }>(c.env.SESSION, key);
    if (!rec) return err("invalid_grant");
    await c.env.SESSION.delete(key); // single use
    if (rec.client_id !== client_id || rec.redirect_uri !== g("redirect_uri")) return err("invalid_grant");
    const v = g("code_verifier");
    if (!v || (await sha256(v)) !== rec.challenge) return err("invalid_grant");
    return c.json(await issue(c.env, client_id), 200, { "cache-control": "no-store" });
  }
  if (gt === "refresh_token") {
    const key = "oauth:rt:" + (await sha256(g("refresh_token")));
    const rec = await getJ<{ client_id: string }>(c.env.SESSION, key);
    if (!rec || rec.client_id !== client_id) return err("invalid_grant");
    await c.env.SESSION.delete(key); // rotate
    return c.json(await issue(c.env, client_id), 200, { "cache-control": "no-store" });
  }
  return err("unsupported_grant_type");
});
