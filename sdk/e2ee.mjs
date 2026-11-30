// E2EE v2 (x25519-aes-256-gcm-hkdf-sha256), as specified by the Private AI Gateway (ACI) protocol:
// https://github.com/Dstack-TEE/private-ai-gateway/blob/main/spec/e2ee-v2.md
//
// The agent encrypts each content field to the attested gateway key, so anything in between (including a
// Harness relay) forwards ciphertext it cannot read. Responses come back encrypted to a fresh client key.
import { createPrivateKey, createPublicKey, generateKeyPairSync, diffieHellman, hkdfSync, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

export const E2EE_ALGO = "x25519-aes-256-gcm-hkdf-sha256";
const INFO = "aci.e2ee.v2.x25519";
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI = Buffer.from("302a300506032b656e032100", "hex");

const hexOf = (b) => Buffer.from(b).toString("hex");
const unhex = (h) => Buffer.from(String(h).replace(/^0x/, ""), "hex");

/** RFC 8785 JCS for the flat AAD objects used here (string and integer values only). */
export function jcs(obj) {
  return "{" + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ":" + (Number.isInteger(obj[k]) ? String(obj[k]) : JSON.stringify(obj[k]))).join(",") + "}";
}
export const requestAad = ({ model, field, nonce, ts }) => jcs({ purpose: "aci.e2ee.request.v2", algo: E2EE_ALGO, model, field, nonce, ts });
export const responseAad = ({ model, id, field, nonce, ts }) => jcs({ purpose: "aci.e2ee.response.v2", algo: E2EE_ALGO, model, id: id ?? "", field, nonce, ts });

export const privateFromSeed = (seed) => createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed)]), format: "der", type: "pkcs8" });
export const publicRaw = (key) => (key.type === "public" ? key : createPublicKey(key)).export({ format: "der", type: "spki" }).subarray(-32);
const publicFromRaw = (raw) => createPublicKey({ key: Buffer.concat([SPKI, Buffer.isBuffer(raw) ? raw : unhex(raw)]), format: "der", type: "spki" });
const aesKey = (priv, pubRaw) => Buffer.from(hkdfSync("sha256", diffieHellman({ privateKey: priv, publicKey: publicFromRaw(pubRaw) }), Buffer.alloc(0), INFO, 32));

/** Encrypt one field value to a recipient X25519 public key (hex). Returns lowercase hex. */
export function encryptField(plaintext, recipientPubHex, aad) {
  const eph = generateKeyPairSync("x25519");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", aesKey(eph.privateKey, recipientPubHex), iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(Buffer.from(String(plaintext), "utf8")), c.final()]);
  return hexOf(Buffer.concat([publicRaw(eph.publicKey), iv, ct, c.getAuthTag()]));
}

/** Decrypt one field value with our X25519 private key. Throws if the tag or AAD does not match. */
export function decryptField(hexValue, privateKey, aad) {
  const b = unhex(hexValue);
  if (b.length < 32 + 12 + 16) throw new Error("e2ee: ciphertext too short");
  const d = createDecipheriv("aes-256-gcm", aesKey(privateKey, b.subarray(0, 32)), b.subarray(32, 44));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(44, b.length - 16)), d.final()]).toString("utf8");
}

/**
 * Encrypt a chat completion request. Every message's content is encrypted (structured content is
 * serialized to compact JSON first, as the spec allows). Returns { body, headers, open } where open()
 * decrypts a buffered response from the gateway.
 */
export function sealChat(body, servicePubHex) {
  if (typeof body.model !== "string") throw new Error("e2ee: request model must be a string");
  const client = generateKeyPairSync("x25519");
  const nonce = hexOf(randomBytes(32));
  const ts = Math.floor(Date.now() / 1000);
  const sealed = { ...body, messages: body.messages.map((m, i) => {
    if (m.content === undefined || m.content === null) return m;
    const plain = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    return { ...m, content: encryptField(plain, servicePubHex, requestAad({ model: body.model, field: `messages.${i}.content`, nonce, ts })) };
  }) };
  const headers = {
    "X-E2EE-Version": "2",
    "X-Client-Pub-Key": hexOf(publicRaw(client.publicKey)),
    "X-Model-Pub-Key": String(servicePubHex).replace(/^0x/, "").toLowerCase(),
    "X-E2EE-Nonce": nonce,
    "X-E2EE-Timestamp": String(ts),
  };
  function open(res) {
    const out = structuredClone(res);
    for (const [pos, ch] of (out.choices || []).entries()) {
      const idx = ch.index ?? pos;
      for (const k of ["content", "reasoning", "reasoning_content"]) {
        const v = ch.message?.[k];
        if (typeof v === "string" && v) ch.message[k] = decryptField(v, client.privateKey, responseAad({ model: body.model, id: res.id ?? "", field: `choices.${idx}.message.${k}`, nonce, ts }));
      }
    }
    return out;
  }
  return { body: sealed, headers, nonce, ts, open };
}
