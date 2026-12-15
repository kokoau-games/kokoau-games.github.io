/**
 * End-to-end encryption for the Team area. Everything here runs in the browser with WebCrypto; the
 * server only ever stores the output.
 *
 * - The password is stretched with PBKDF2 and split with HKDF into two unrelated values: the
 *   password Supabase sees (`authPassword`) and the `vaultKey` that never leaves the browser.
 * - Each user has an ECDH P-256 key pair. The private key is stored encrypted with the vaultKey.
 * - Each team has a random AES-256 key per version, wrapped for each member with their public key.
 * - Content is sealed with AES-GCM. The associated data names the row it belongs to, so the server
 *   cannot move a ciphertext to another row, team or member without decryption failing.
 * - An invite link carries a random secret in the URL fragment (never sent to a server). The server
 *   stores the SHA-256 of a proof derived from it, and the team keys sealed with a second key derived
 *   from it.
 *
 * Only erasable TypeScript syntax is used, so Node can load this file directly.
 */

type Bytes = Uint8Array<ArrayBuffer>;

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const PBKDF2_ITERATIONS = 600_000;
const EC = { name: "ECDH", namedCurve: "P-256" } as const;

// ------------------------------------------------------------------------------------------------
// Encoding
// ------------------------------------------------------------------------------------------------

export function toB64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromB64(text: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Invalid base64");
	const padded = text.replaceAll("-", "+").replaceAll("_", "/");
	const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

export function toHex(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomBytes(length: number): Bytes {
	return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function utf8(text: string): Bytes {
	return encoder.encode(text) as Bytes;
}

// ------------------------------------------------------------------------------------------------
// Primitives
// ------------------------------------------------------------------------------------------------

async function hkdfBits(secret: Bytes, info: string): Promise<Bytes> {
	const key = await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
	const bits = await subtle.deriveBits(
		{ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8(info) },
		key,
		256
	);
	return new Uint8Array(bits);
}

async function aesKey(raw: Bytes, extractable = false): Promise<CryptoKey> {
	return subtle.importKey("raw", raw, { name: "AES-GCM", length: 256 }, extractable, ["encrypt", "decrypt"]);
}

/** AES-GCM with a fresh 96-bit IV. Output: `v1.<iv>.<ciphertext>`. */
export async function seal(key: CryptoKey, plaintext: Bytes, aad: string): Promise<string> {
	const iv = randomBytes(12);
	const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(aad) }, key, plaintext);
	return `v1.${toB64(iv)}.${toB64(new Uint8Array(ct))}`;
}

/** Throws if the box was tampered with, or was sealed with another key or associated data. */
export async function open(key: CryptoKey, box: string, aad: string): Promise<Bytes> {
	const parts = box.split(".");
	if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Unknown ciphertext format");
	const iv = fromB64(parts[1] ?? "");
	if (iv.length !== 12) throw new Error("Bad IV");
	const pt = await subtle.decrypt(
		{ name: "AES-GCM", iv, additionalData: utf8(aad) },
		key,
		fromB64(parts[2] ?? "")
	);
	return new Uint8Array(pt);
}

// ------------------------------------------------------------------------------------------------
// Password
// ------------------------------------------------------------------------------------------------

export interface PasswordKeys {
	/** Sent to Supabase Auth as the account password. Reveals nothing about the vault key. */
	authPassword: string;
	/** Decrypts the user's private key. Never leaves the browser. */
	vaultKey: CryptoKey;
}

export async function derivePasswordKeys(
	email: string,
	password: string,
	iterations = PBKDF2_ITERATIONS
): Promise<PasswordKeys> {
	const base = await subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
	const master = new Uint8Array(
		await subtle.deriveBits(
			{
				name: "PBKDF2",
				hash: "SHA-256",
				salt: utf8(`kokoau-team-v1|${email.trim().toLowerCase()}`),
				iterations
			},
			base,
			256
		)
	);
	const authBits = await hkdfBits(master, "kokoau auth password");
	const vaultBits = await hkdfBits(master, "kokoau vault key");
	return { authPassword: `kk1.${toB64(authBits)}`, vaultKey: await aesKey(vaultBits) };
}

// ------------------------------------------------------------------------------------------------
// User key pair
// ------------------------------------------------------------------------------------------------

export interface NewUserKeys {
	publicKey: string;
	encPrivateKey: string;
	privateKey: CryptoKey;
}

export async function createUserKeys(vaultKey: CryptoKey): Promise<NewUserKeys> {
	const pair = await subtle.generateKey(EC, true, ["deriveBits"]);
	const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
	const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
	const encPrivateKey = await seal(vaultKey, pkcs8, "private-key");
	pkcs8.fill(0);
	return { publicKey: toB64(spki), encPrivateKey, privateKey: await unlockPrivateKey(vaultKey, encPrivateKey) };
}

export async function unlockPrivateKey(vaultKey: CryptoKey, encPrivateKey: string): Promise<CryptoKey> {
	const pkcs8 = await open(vaultKey, encPrivateKey, "private-key");
	const key = await subtle.importKey("pkcs8", pkcs8, EC, false, ["deriveBits"]);
	pkcs8.fill(0);
	return key;
}

// ------------------------------------------------------------------------------------------------
// Wrapping data for one user (ECIES: ephemeral ECDH + HKDF + AES-GCM)
// ------------------------------------------------------------------------------------------------

async function sharedKey(privateKey: CryptoKey, publicKey: CryptoKey, aad: string): Promise<CryptoKey> {
	const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256));
	return aesKey(await hkdfBits(shared, `kokoau wrap|${aad}`));
}

/** Output: `w1.<ephemeral public key>.<iv>.<ciphertext>`. */
export async function wrapForUser(data: Bytes, recipientPublicKey: string, aad: string): Promise<string> {
	const recipient = await subtle.importKey("spki", fromB64(recipientPublicKey), EC, false, []);
	const ephemeral = await subtle.generateKey(EC, true, ["deriveBits"]);
	const key = await sharedKey(ephemeral.privateKey, recipient, aad);
	const ephPublic = new Uint8Array(await subtle.exportKey("spki", ephemeral.publicKey));
	const box = await seal(key, data, aad);
	return `w1.${toB64(ephPublic)}.${box.slice(3)}`;
}

export async function unwrapForMe(wrapped: string, privateKey: CryptoKey, aad: string): Promise<Bytes> {
	const parts = wrapped.split(".");
	if (parts.length !== 4 || parts[0] !== "w1") throw new Error("Unknown wrapped key format");
	const ephPublic = await subtle.importKey("spki", fromB64(parts[1] ?? ""), EC, false, []);
	const key = await sharedKey(privateKey, ephPublic, aad);
	return open(key, `v1.${parts[2]}.${parts[3]}`, aad);
}

// ------------------------------------------------------------------------------------------------
// Team keys
// ------------------------------------------------------------------------------------------------

export interface TeamKeyring {
	teamId: string;
	current: number;
	raw: Map<number, Bytes>;
	keys: Map<number, CryptoKey>;
}

export function teamKeyAad(teamId: string, version: number, userId: string): string {
	return `team-key|${teamId}|${version}|${userId}`;
}

export function newTeamKey(): Bytes {
	return randomBytes(32);
}

export async function buildKeyring(teamId: string, raw: Map<number, Bytes>): Promise<TeamKeyring> {
	const keys = new Map<number, CryptoKey>();
	for (const [version, bytes] of raw) {
		if (bytes.length !== 32) throw new Error("Bad team key");
		keys.set(version, await aesKey(bytes));
	}
	if (keys.size === 0) throw new Error("No team keys");
	return { teamId, current: Math.max(...keys.keys()), raw, keys };
}

export interface Sealed {
	payload: string;
	key_version: number;
}

export function contentAad(kind: string, teamId: string, rowId: string, version: number): string {
	return `${kind}|${teamId}|${rowId}|v${version}`;
}

export async function encryptJSON(ring: TeamKeyring, kind: string, rowId: string, value: unknown): Promise<Sealed> {
	const key = ring.keys.get(ring.current);
	if (!key) throw new Error("Missing current team key");
	const payload = await seal(key, utf8(JSON.stringify(value)), contentAad(kind, ring.teamId, rowId, ring.current));
	return { payload, key_version: ring.current };
}

export async function decryptJSON<T>(ring: TeamKeyring, kind: string, rowId: string, sealed: Sealed): Promise<T> {
	const key = ring.keys.get(sealed.key_version);
	if (!key) throw new Error("Missing team key for this version");
	const bytes = await open(key, sealed.payload, contentAad(kind, ring.teamId, rowId, sealed.key_version));
	return JSON.parse(decoder.decode(bytes)) as T;
}

/** Files: binary AES-GCM, `iv (12 bytes) || ciphertext`, bound to the team, file id and key version. */
export async function encryptBytes(ring: TeamKeyring, fileId: string, data: Bytes): Promise<{ blob: Bytes; key_version: number }> {
	const key = ring.keys.get(ring.current);
	if (!key) throw new Error("Missing current team key");
	const iv = randomBytes(12);
	const aad = utf8(contentAad("file", ring.teamId, fileId, ring.current));
	const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, data));
	const blob = new Uint8Array(12 + ct.length);
	blob.set(iv);
	blob.set(ct, 12);
	return { blob, key_version: ring.current };
}

export async function decryptBytes(ring: TeamKeyring, fileId: string, version: number, blob: Bytes): Promise<Bytes> {
	const key = ring.keys.get(version);
	if (!key) throw new Error("Missing team key for this version");
	if (blob.length < 28) throw new Error("File is damaged");
	const aad = utf8(contentAad("file", ring.teamId, fileId, version));
	const pt = await subtle.decrypt({ name: "AES-GCM", iv: blob.slice(0, 12), additionalData: aad }, key, blob.slice(12));
	return new Uint8Array(pt);
}

// ------------------------------------------------------------------------------------------------
// Invites
// ------------------------------------------------------------------------------------------------

async function inviteSecrets(secret: Bytes): Promise<{ proof: Bytes; key: CryptoKey }> {
	return {
		proof: await hkdfBits(secret, "kokoau invite proof"),
		key: await aesKey(await hkdfBits(secret, "kokoau invite key"))
	};
}

function inviteAad(inviteId: string, teamId: string): string {
	return `invite|${inviteId}|${teamId}`;
}

export interface NewInvite {
	id: string;
	/** Goes into the link fragment: `/team/join#<token>`. */
	token: string;
	/** For the `bytea` column, in PostgREST's hex form. */
	proofHash: string;
	wrappedKeys: string;
}

export async function createInvite(ring: TeamKeyring): Promise<NewInvite> {
	const id = globalThis.crypto.randomUUID();
	const secret = randomBytes(32);
	const { proof, key } = await inviteSecrets(secret);
	const proofHash = new Uint8Array(await subtle.digest("SHA-256", proof));
	const bundle: Record<string, string> = {};
	for (const [version, raw] of ring.raw) bundle[String(version)] = toB64(raw);
	const wrappedKeys = await seal(key, utf8(JSON.stringify(bundle)), inviteAad(id, ring.teamId));
	return { id, token: `${id}.${toB64(secret)}`, proofHash: `\\x${toHex(proofHash)}`, wrappedKeys };
}

export interface OpenedInvite {
	id: string;
	proof: string;
	key: CryptoKey;
}

export async function openInviteToken(token: string): Promise<OpenedInvite> {
	const match = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(token.trim());
	if (!match) throw new Error("This invite link is incomplete. Copy the whole link.");
	const { proof, key } = await inviteSecrets(fromB64(match[2] ?? ""));
	return { id: match[1] ?? "", proof: toHex(proof), key };
}

export async function readInviteKeys(
	invite: OpenedInvite,
	teamId: string,
	wrappedKeys: string
): Promise<Map<number, Bytes>> {
	const bundle = JSON.parse(decoder.decode(await open(invite.key, wrappedKeys, inviteAad(invite.id, teamId)))) as Record<
		string,
		string
	>;
	const raw = new Map<number, Bytes>();
	for (const [version, b64] of Object.entries(bundle)) raw.set(Number(version), fromB64(b64));
	return raw;
}
