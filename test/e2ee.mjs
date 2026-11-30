// E2EE v2 against the official test vectors, plus a full round trip that plays the gateway's side.
// Vectors: https://github.com/Dstack-TEE/private-ai-gateway/blob/main/spec/e2ee-v2-test-vectors.md
import { privateFromSeed, publicRaw, requestAad, responseAad, encryptField, decryptField, sealChat, E2EE_ALGO } from "../sdk/e2ee.mjs";

let pass = 0, fail = 0;
const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };

// official vectors
const service = privateFromSeed(Buffer.alloc(32, 3));
const servicePub = publicRaw(service).toString("hex");
ok("service public key from seed 32×0x03", servicePub === "5dfedd3b6bd47f6fa28ee15d969d5bb0ea53774d488bdaf9df1c6e0124b3ef22", servicePub);
const nonce = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", ts = 1750000000;
ok("request AAD bytes match the vector",
  requestAad({ model: "demo-model", field: "messages.0.content", nonce, ts }) ===
  `{"algo":"x25519-aes-256-gcm-hkdf-sha256","field":"messages.0.content","model":"demo-model","nonce":"${nonce}","purpose":"aci.e2ee.request.v2","ts":1750000000}`);
ok("response AAD bytes match the vector",
  responseAad({ model: "demo-model", id: "chatcmpl-123", field: "choices.0.message.content", nonce, ts }) ===
  `{"algo":"x25519-aes-256-gcm-hkdf-sha256","field":"choices.0.message.content","id":"chatcmpl-123","model":"demo-model","nonce":"${nonce}","purpose":"aci.e2ee.response.v2","ts":1750000000}`);

// round trip: agent seals a request, "gateway" decrypts with the service key and answers encrypted to the client
const req = { model: "demo-model", messages: [{ role: "system", content: "be brief" }, { role: "user", content: "what is 2+2? 🤖" }] };
const s = sealChat(req, servicePub);
ok("request content is ciphertext, not plaintext", !JSON.stringify(s.body).includes("2+2") && /^[0-9a-f]+$/.test(s.body.messages[1].content));
ok("required E2EE v2 headers present", s.headers["X-E2EE-Version"] === "2" && s.headers["X-Model-Pub-Key"] === servicePub && /^[0-9a-f]{64}$/.test(s.headers["X-E2EE-Nonce"]) && /^[0-9a-f]{64}$/.test(s.headers["X-Client-Pub-Key"]));
const got = decryptField(s.body.messages[1].content, service, requestAad({ model: req.model, field: "messages.1.content", nonce: s.nonce, ts: s.ts }));
ok("gateway side decrypts the user message exactly", got === "what is 2+2? 🤖");
let moved = false; try { decryptField(s.body.messages[1].content, service, requestAad({ model: req.model, field: "messages.0.content", nonce: s.nonce, ts: s.ts })); } catch { moved = true; }
ok("ciphertext moved to another field fails (AAD binds the field)", moved);
let other = false; try { decryptField(s.body.messages[1].content, service, requestAad({ model: "other-model", field: "messages.1.content", nonce: s.nonce, ts: s.ts })); } catch { other = true; }
ok("ciphertext replayed for another model fails", other);
const res = { id: "chatcmpl-9", choices: [{ index: 0, message: { role: "assistant", content: encryptField("4", s.headers["X-Client-Pub-Key"], responseAad({ model: req.model, id: "chatcmpl-9", field: "choices.0.message.content", nonce: s.nonce, ts: s.ts })) } }] };
ok("agent decrypts the encrypted answer", s.open(res).choices[0].message.content === "4");
ok("algorithm is the recommended browser-native suite", E2EE_ALGO === "x25519-aes-256-gcm-hkdf-sha256");

console.log(`Harness E2EE · ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
