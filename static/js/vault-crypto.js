// Шифрование сейфа целиком в браузере (WebCrypto). На ноду уходит только шифротекст.
// AES-256-GCM; ключ сейфа завёрнут отдельно для каждого YubiKey (WebAuthn PRF) и для кода восстановления.
const enc = new TextEncoder();
const dec = new TextDecoder();
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const toB64 = (bytes) => btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join(''));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(material, salt, info) {
  const base = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function seal(key, data, label) {
  const iv = random(12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, key, data));
  const out = new Uint8Array(12 + body.length);
  out.set(iv);
  out.set(body, 12);
  return out;
}

async function unseal(key, data, label) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12), additionalData: enc.encode(label) }, key, data.subarray(12)));
}

async function wrapMaster(master, material, vaultId, type) {
  const salt = random(32);
  const key = await deriveKey(material, salt, 'mydia-wrap-' + type);
  return { type, salt: toB64(salt), data: toB64(await seal(key, master, vaultId + ':' + type)) };
}

async function unwrapMaster(wrap, material, vaultId) {
  const key = await deriveKey(material, fromB64(wrap.salt), 'mydia-wrap-' + wrap.type);
  return unseal(key, fromB64(wrap.data), vaultId + ':' + wrap.type);
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** 32 символа по 5 бит = 160 бит случайности. */
function newRecoveryCode() {
  return Array.from(random(32), (b) => ALPHABET[b & 31]).join('').match(/.{4}/g).join('-');
}
const recoveryBytes = (code) => enc.encode(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));

function checkWebAuthn() {
  if (!window.PublicKeyCredential) throw new Error('Браузер не поддерживает ключи безопасности');
  if (/^[\d.]+$|:/.test(location.hostname)) throw new Error('YubiKey не работает по IP-адресу: откройте http://localhost:' + (location.port || 80) + ' или домен с https');
}

/** Секрет PRF от одного из ключей. Один и тот же ключ + соль дают один и тот же секрет. */
async function prfSecret(credIds, salt) {
  const assertion = await navigator.credentials.get({ publicKey: {
    challenge: random(32), rpId: location.hostname, userVerification: 'required',
    allowCredentials: credIds.map((id) => ({ type: 'public-key', id: fromB64(id) })),
    extensions: { prf: { eval: { first: salt } } },
  } });
  const result = assertion.getClientExtensionResults().prf?.results?.first;
  if (!result) throw new Error('Этот ключ или браузер не поддерживает PRF (hmac-secret)');
  return { secret: new Uint8Array(result), credId: toB64(assertion.rawId) };
}

async function registerKey(name, existing, salt) {
  checkWebAuthn();
  const credential = await navigator.credentials.create({ publicKey: {
    rp: { name: 'MY_DIA', id: location.hostname },
    user: { id: random(16), name: 'mydia-' + name, displayName: 'MY_DIA сейф: ' + name },
    challenge: random(32),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { userVerification: 'required', residentKey: 'discouraged' },
    excludeCredentials: existing.map((id) => ({ type: 'public-key', id: fromB64(id) })),
    hints: ['security-key'],
    extensions: { prf: {} },
  } });
  if (!credential.getClientExtensionResults().prf?.enabled) throw new Error('Этот ключ или браузер не поддерживает PRF (hmac-secret)');
  return prfSecret([toB64(credential.rawId)], salt);
}
