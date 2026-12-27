const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const IV_SIZE = 16;
const KEY_SIZE = 16;

function validateAndImportKey(keyStr: string, usage: ('encrypt' | 'decrypt')[]): Promise<CryptoKey> {
  const keyBytes = textEncoder.encode(keyStr);
  if (keyBytes.byteLength !== KEY_SIZE) {
    throw new Error(`Invalid AES-128 key length: ${keyBytes.byteLength} bytes (required: 16 bytes)`);
  }
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, usage);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encrypt bytes using AES-128-CBC (PKCS#7 padding).
 * Matches GTransAgent TransDataConverter: Base64([IV(16 bytes)] + [ciphertext]).
 */
export async function encryptBytes(plaintext: Uint8Array, keyStr: string): Promise<string> {
  const key = await validateAndImportKey(keyStr, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(IV_SIZE));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, plaintext)
  );
  const combined = new Uint8Array(IV_SIZE + encrypted.byteLength);
  combined.set(iv, 0);
  combined.set(encrypted, IV_SIZE);
  return bytesToBase64(combined);
}

/**
 * Decrypt Base64([IV(16 bytes)] + [ciphertext]) using AES-128-CBC (PKCS#7 padding).
 */
export async function decryptBytes(inputBase64: string, keyStr: string): Promise<Uint8Array> {
  const key = await validateAndImportKey(keyStr, ['decrypt']);
  const encryptedData = base64ToBytes(inputBase64);
  if (encryptedData.byteLength < IV_SIZE + 16) {
    throw new Error('Invalid encrypted data length');
  }
  const iv = encryptedData.subarray(0, IV_SIZE);
  const ciphertext = encryptedData.subarray(IV_SIZE);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, ciphertext);
  return new Uint8Array(decrypted);
}

export async function encryptText(text: string, keyStr: string): Promise<string> {
  return encryptBytes(textEncoder.encode(text), keyStr);
}

export async function decryptText(inputBase64: string, keyStr: string): Promise<string> {
  const bytes = await decryptBytes(inputBase64, keyStr);
  return textDecoder.decode(bytes);
}

/**
 * Generate a 16-character alphanumeric security key matching GTransAgent's .skey format.
 */
export function generateSecurityKey(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const random = crypto.getRandomValues(new Uint8Array(KEY_SIZE));
  let result = '';
  for (let i = 0; i < KEY_SIZE; i++) {
    result += chars[random[i] % chars.length];
  }
  return result;
}
