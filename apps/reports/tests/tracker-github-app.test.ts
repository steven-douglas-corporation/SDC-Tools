// Signing in to GitHub as the tracker's own app (src/modules/tracker/github-app.ts). GitHub is
// replaced by a canned answer throughout, and the key is one made for the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appJwt, appSettings, installationToken } from "../src/modules/tracker/github-app";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const NOW = new Date("2026-12-04T18:00:00Z");
const part = (jwt: string, i: number) => JSON.parse(Buffer.from(jwt.split(".")[i]!, "base64url").toString());

test("the signed note names the app, is short-lived, and verifies against the app's key", () => {
  const jwt = appJwt("6062870", PEM, NOW);
  const [header, claims, signature] = jwt.split(".");
  assert.deepEqual(part(jwt, 0), { alg: "RS256", typ: "JWT" });
  const body = part(jwt, 1);
  assert.equal(body.iss, "6062870");
  const at = NOW.getTime() / 1000;
  assert.equal(body.iat, at - 60, "dated a minute back, for a clock that runs fast");
  assert.ok(body.exp - at <= 600, "GitHub refuses one good for more than ten minutes");
  assert.ok(
    createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature!, "base64url")),
  );
});

test("the app is used only when both of its settings are there", () => {
  assert.equal(appSettings({}), null, "neither: the job uses the gh sign-in of whoever runs it");
  assert.deepEqual(appSettings({ TRACKER_GITHUB_APP_ID: " 6062870 ", TRACKER_GITHUB_APP_KEY_FILE: "C:/k.pem" }), {
    appId: "6062870",
    keyFile: "C:/k.pem",
  });
  assert.throws(() => appSettings({ TRACKER_GITHUB_APP_ID: "6062870" }), /must both be set/);
  assert.throws(() => appSettings({ TRACKER_GITHUB_APP_ID: "abc", TRACKER_GITHUB_APP_KEY_FILE: "k" }), /a number/);
});

test("a one-hour pass is asked for the installation on the repository", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ghapp-"));
  try {
    const keyFile = join(dir, "k.pem");
    writeFileSync(keyFile, PEM);
    const calls: string[] = [];
    const fetcher = async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      assert.match((init.headers as Record<string, string>).Authorization!, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      return url.endsWith("/installation")
        ? Response.json({ id: 189 })
        : Response.json({ token: "one-hour-pass", expires_at: "2026-12-04T19:00:00Z" });
    };
    const pass = await installationToken("owner/repo", { appId: "1", keyFile }, fetcher, NOW);
    assert.deepEqual(pass, { token: "one-hour-pass", expiresAt: "2026-12-04T19:00:00Z" });
    assert.deepEqual(calls, [
      "GET https://api.github.com/repos/owner/repo/installation",
      "POST https://api.github.com/app/installations/189/access_tokens",
    ]);

    const refused = async () => new Response('{"message":"Not Found"}', { status: 404 });
    await assert.rejects(
      installationToken("owner/repo", { appId: "1", keyFile }, refused, NOW),
      /GitHub answered 404 to GET \/repos\/owner\/repo\/installation/,
    );
    await assert.rejects(
      installationToken("owner/repo", { appId: "1", keyFile: join(dir, "missing.pem") }, fetcher, NOW),
      /key file could not be read \(ENOENT\)/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
