// Harness Chat core, runs in the browser. E2EE v2 (x25519-aes-256-gcm-hkdf-sha256) and receipt checks.
import { x25519, ed25519 } from "@noble/curves/ed25519";
const ALGO = "x25519-aes-256-gcm-hkdf-sha256", INFO = "aci.e2ee.v2.x25519";
const te = new TextEncoder(), td = new TextDecoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => new Uint8Array(String(h).replace(/^0x/, "").match(/.{2}/g).map((x) => parseInt(x, 16)));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
export const sha256 = async (data) => hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? te.encode(data) : data));

// RFC 8785 JCS (strings, integers, booleans, null, arrays, objects)
export function jcs(v) {
  if (v === null || typeof v !== "object") return typeof v === "number" ? (Number.isInteger(v) ? String(v) : JSON.stringify(v)) : JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(jcs).join(",") + "]";
  return "{" + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ":" + jcs(v[k])).join(",") + "}";
}
const reqAad = (o) => jcs({ purpose: "aci.e2ee.request.v2", algo: ALGO, ...o });
const resAad = (o) => jcs({ purpose: "aci.e2ee.response.v2", algo: ALGO, ...o });

async function aesKey(priv, pub, usage) {
  const shared = x25519.getSharedSecret(priv, pub);
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(INFO) }, ikm, { name: "AES-GCM", length: 256 }, false, [usage]);
}
export async function encryptField(plain, recipientHex, aad) {
  const eph = x25519.utils.randomPrivateKey(), iv = rand(12);
  const k = await aesKey(eph, unhex(recipientHex), "encrypt");
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, k, te.encode(plain)));
  return hex(cat(x25519.getPublicKey(eph), iv, ct));
}
export async function decryptField(h, priv, aad) {
  const b = unhex(h);
  const k = await aesKey(priv, b.slice(0, 32), "decrypt");
  return td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(32, 44), additionalData: te.encode(aad) }, k, b.slice(44)));
}
export const pubFromSeed = (seed) => hex(x25519.getPublicKey(seed));

export async function seal(body, servicePub) {
  const client = x25519.utils.randomPrivateKey();
  const nonce = hex(rand(32)), ts = Math.floor(Date.now() / 1000);
  const messages = [];
  for (const [i, m] of body.messages.entries()) {
    const plain = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    messages.push({ ...m, content: await encryptField(plain, servicePub, reqAad({ model: body.model, field: `messages.${i}.content`, nonce, ts })) });
  }
  const headers = { "X-E2EE-Version": "2", "X-Client-Pub-Key": hex(x25519.getPublicKey(client)), "X-Model-Pub-Key": servicePub.replace(/^0x/, "").toLowerCase(), "X-E2EE-Nonce": nonce, "X-E2EE-Timestamp": String(ts) };
  async function open(res) {
    const out = structuredClone(res);
    for (const [pos, ch] of (out.choices || []).entries()) {
      const idx = ch.index ?? pos;
      for (const k of ["content", "reasoning", "reasoning_content"]) {
        const v = ch.message?.[k];
        if (typeof v === "string" && v) ch.message[k] = await decryptField(v, client, resAad({ model: body.model, id: res.id ?? "", field: `choices.${idx}.message.${k}`, nonce, ts }));
      }
    }
    return out;
  }
  return { body: { ...body, messages }, headers, open };
}

export async function checkReceipt({ receipt, attestation, requestBody, responseBytes }) {
  const ks = attestation.attestation.workload_keyset;
  const ev = (t) => receipt.event_log.find((e) => e.type === t) || {};
  const key = ks.receipt_signing_keys.find((k) => k.key_id === receipt.key_id);
  const { signature, ...unsigned } = receipt;
  let sigOk = false;
  try { sigOk = !!key && key.algo === "ed25519" && ed25519.verify(unhex(String(signature).replace(/^0x/, "")), te.encode(jcs(unsigned)), unhex(key.public_key)); } catch { sigOk = false; }
  const up = ev("upstream.verified");
  const checks = {
    keysetDigest: "sha256:" + (await sha256(jcs(ks))) === attestation.workload_keyset_digest && receipt.workload_keyset_digest === attestation.workload_keyset_digest,
    keysetNotExpired: Number(ks.not_after) > Date.now() / 1000,
    receiptSignature: sigOk,
    requestHash: ev("request.received").body_hash === "sha256:" + (await sha256(JSON.stringify(requestBody))),
    responseHash: ev("response.returned").body_hash === "sha256:" + (await sha256(responseBytes)),
    upstreamVerified: up.result === "verified" && up.required === true,
  };
  return { checks, verified: Object.values(checks).every(Boolean), session: up.session_id || null, tee: up.tee || up.platform || null };
}
export const newToken = () => hex(rand(32));
export { hex, unhex };
