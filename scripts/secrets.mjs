// The tokens of the users are encrypted with AES-256-GCM before they go into user_credential. Only the sync service has
// the key CREDENTIAL_KEY, so a copy of the database alone gives no token. keyId says which key it was.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const IV = 12;
const TAG = 16;

/** CREDENTIAL_KEY is 32 bytes as 64 hex characters. */
export function parseKey(key) {
  if (!/^[0-9a-fA-F]{64}$/.test(key ?? '')) throw new Error('CREDENTIAL_KEY must be 64 hex characters (32 bytes). `npm run setup` makes it.');
  return Buffer.from(key, 'hex');
}

export const keyId = (key) => createHash('sha256').update(parseKey(key)).digest('hex').slice(0, 8);

/** plain: any JSON value. Returns { secret: Buffer (iv, tag, ciphertext), keyId }. */
export function encrypt(plain, key) {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', parseKey(key), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(plain), 'utf8'), cipher.final()]);
  return { secret: Buffer.concat([iv, cipher.getAuthTag(), data]), keyId: keyId(key) };
}

/** row: { secret, keyId } (key_id of the table works too). Returns the value. Throws for another key or a changed value. */
export function decrypt(row, key) {
  const id = row.keyId ?? row.key_id;
  if (id && id !== keyId(key)) throw new Error('This token was encrypted with another CREDENTIAL_KEY. Type the token again in the Setup panel.');
  const secret = Buffer.from(row.secret);
  const decipher = createDecipheriv('aes-256-gcm', parseKey(key), secret.subarray(0, IV));
  decipher.setAuthTag(secret.subarray(IV, IV + TAG));
  return JSON.parse(Buffer.concat([decipher.update(secret.subarray(IV + TAG)), decipher.final()]).toString('utf8'));
}
