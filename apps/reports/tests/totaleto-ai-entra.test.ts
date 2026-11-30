import { test } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { EntraTokenError, peekKeyId, verifyEntraIdToken, type Jwk } from "../src/modules/totaleto-ai/service/entra-id-token";

const TENANT = "11111111-1111-1111-1111-111111111111";
const CLIENT = "22222222-2222-2222-2222-222222222222";
const NOW = 1_800_000_000_000; // a fixed "now" in ms
const nowS = NOW / 1000;

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk: Jwk = { ...(publicKey.export({ format: "jwk" }) as Jwk), kid: "key-1" };
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function makeToken(
  claims: Record<string, unknown> = {},
  options: { header?: Record<string, unknown>; signWith?: typeof privateKey } = {},
): string {
  const header = b64({ alg: "RS256", typ: "JWT", kid: "key-1", ...options.header });
  const payload = b64({
    aud: CLIENT,
    iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
    exp: nowS + 3600,
    nbf: nowS - 60,
    preferred_username: "Pat.Example@SDCAutomation.com",
    oid: "oid-1",
    name: "Pat Example",
    ...claims,
  });
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(options.signWith ?? privateKey).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

const config = { tenantId: TENANT, clientId: CLIENT };
const deps = { fetchKeys: async () => [jwk], now: () => NOW };
const rejects = (token: string, pattern: RegExp, cfg = config) =>
  assert.rejects(verifyEntraIdToken(token, cfg, deps), (e: unknown) => e instanceof EntraTokenError && pattern.test(e.message));

test("a valid token names the person, with the address lowercased", async () => {
  const claims = await verifyEntraIdToken(makeToken(), config, deps);
  assert.deepEqual(claims, { email: "pat.example@sdcautomation.com", oid: "oid-1", name: "Pat Example" });
});

test("the email claim is preferred over preferred_username when both are present", async () => {
  const claims = await verifyEntraIdToken(makeToken({ email: "pat@sdcautomation.com" }), config, deps);
  assert.equal(claims.email, "pat@sdcautomation.com");
});

test("the older sts.windows.net issuer for the same tenant is accepted", async () => {
  const claims = await verifyEntraIdToken(makeToken({ iss: `https://sts.windows.net/${TENANT}/` }), config, deps);
  assert.equal(claims.oid, "oid-1");
});

test("a token signed by someone else is refused", async () => {
  await rejects(makeToken({}, { signWith: other.privateKey }), /signature is not valid/);
});

test("a token whose contents were changed after signing is refused", async () => {
  const [h, , s] = makeToken().split(".");
  const forged = b64({ aud: CLIENT, iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, exp: nowS + 3600, preferred_username: "ceo@sdcautomation.com" });
  await rejects(`${h}.${forged}.${s}`, /signature is not valid/);
});

test("an unsigned ('alg: none') token is refused", async () => {
  const header = b64({ alg: "none", kid: "key-1" });
  const payload = makeToken().split(".")[1];
  await rejects(`${header}.${payload}.`, /unexpected signature type/);
});

test("an HMAC token is refused, so the public key cannot be used as a shared secret", async () => {
  await rejects(makeToken({}, { header: { alg: "HS256" } }), /unexpected signature type/);
});

test("a token for a different application is refused", async () => {
  await rejects(makeToken({ aud: "33333333-3333-3333-3333-333333333333" }), /different application/);
});

test("a token from a different tenant is refused", async () => {
  await rejects(makeToken({ iss: "https://login.microsoftonline.com/99999999-9999-9999-9999-999999999999/v2.0" }), /not issued by SDC/);
});

test("an expired token is refused, with a small allowance for clock difference", async () => {
  await rejects(makeToken({ exp: nowS - 600 }), /expired/);
  const claims = await verifyEntraIdToken(makeToken({ exp: nowS - 30 }), config, deps);
  assert.equal(claims.oid, "oid-1");
});

test("a token with no expiry is refused", async () => {
  await rejects(makeToken({ exp: undefined }), /expired/);
});

test("a token that is not valid yet is refused", async () => {
  await rejects(makeToken({ nbf: nowS + 3600 }), /not valid yet/);
});

test("a token signed with a key Microsoft does not list is refused", async () => {
  await rejects(makeToken({}, { header: { kid: "unknown" } }), /does not list/);
});

test("a token with no address is refused", async () => {
  await rejects(makeToken({ preferred_username: undefined }), /no email address/);
});

test("missing, malformed and oversized tokens are refused", async () => {
  await rejects("", /Missing sign-in token/);
  await rejects("not-a-token", /not readable/);
  await rejects("a.b.c", /not readable/);
  await rejects("x".repeat(9000), /Missing sign-in token/);
});

test("with sign-in not configured on the server, every token is refused", async () => {
  await rejects(makeToken(), /not configured/, { tenantId: "", clientId: CLIENT });
  await rejects(makeToken(), /not configured/, { tenantId: TENANT, clientId: "" });
});

test("peekKeyId reads the key name and never throws", () => {
  assert.equal(peekKeyId(makeToken()), "key-1");
  assert.equal(peekKeyId("garbage"), null);
  assert.equal(peekKeyId(""), null);
});
