import { describe, expect, it } from "vitest";

import {
	buildKeyring,
	createInvite,
	createUserKeys,
	decryptJSON,
	derivePasswordKeys,
	encryptJSON,
	fromB64,
	newTeamKey,
	open,
	openInviteToken,
	readInviteKeys,
	seal,
	teamKeyAad,
	toB64,
	unlockPrivateKey,
	unwrapForMe,
	wrapForUser
} from "@/lib/team/crypto";

// Fewer PBKDF2 rounds keep the tests fast; the algorithm is the same.
const ROUNDS = 1000;
const TEAM = "11111111-1111-4111-8111-111111111111";

async function ring(versions = 1) {
	const raw = new Map<number, Uint8Array<ArrayBuffer>>();
	for (let v = 1; v <= versions; v++) raw.set(v, newTeamKey());
	return buildKeyring(TEAM, raw);
}

describe("password keys", () => {
	it("are deterministic per email and password", async () => {
		const a = await derivePasswordKeys("Head@Example.com ", "correct horse", ROUNDS);
		const b = await derivePasswordKeys("head@example.com", "correct horse", ROUNDS);
		expect(a.authPassword).toBe(b.authPassword);
		expect(a.authPassword.length).toBeLessThanOrEqual(72); // bcrypt limit in Supabase Auth
	});

	it("give the server a value that does not contain or reveal the password", async () => {
		const k = await derivePasswordKeys("a@b.c", "hunter2-hunter2", ROUNDS);
		expect(k.authPassword).not.toContain("hunter2");
		expect(k.vaultKey.extractable).toBe(false);
	});

	it("differ for another password or another email", async () => {
		const a = await derivePasswordKeys("a@b.c", "password-one", ROUNDS);
		const b = await derivePasswordKeys("a@b.c", "password-two", ROUNDS);
		const c = await derivePasswordKeys("x@b.c", "password-one", ROUNDS);
		expect(new Set([a.authPassword, b.authPassword, c.authPassword]).size).toBe(3);
	});

	it("unlock the private key only with the right password", async () => {
		const right = await derivePasswordKeys("a@b.c", "right password", ROUNDS);
		const wrong = await derivePasswordKeys("a@b.c", "wrong password", ROUNDS);
		const user = await createUserKeys(right.vaultKey);
		await expect(unlockPrivateKey(right.vaultKey, user.encPrivateKey)).resolves.toBeDefined();
		await expect(unlockPrivateKey(wrong.vaultKey, user.encPrivateKey)).rejects.toThrow();
	});
});

describe("sealing", () => {
	it("rejects tampering and the wrong associated data", async () => {
		const key = await globalThis.crypto.subtle.importKey("raw", newTeamKey(), "AES-GCM", false, [
			"encrypt",
			"decrypt"
		]);
		const box = await seal(key, new TextEncoder().encode("secret plan") as Uint8Array<ArrayBuffer>, "row-1");
		expect(new TextDecoder().decode(await open(key, box, "row-1"))).toBe("secret plan");
		await expect(open(key, box, "row-2")).rejects.toThrow();

		const [v, iv, ct] = box.split(".");
		const bytes = fromB64(ct ?? "");
		bytes[0] = (bytes[0] ?? 0) ^ 1;
		await expect(open(key, `${v}.${iv}.${toB64(bytes)}`, "row-1")).rejects.toThrow();
	});

	it("uses a new IV every time", async () => {
		const r = await ring();
		const a = await encryptJSON(r, "message", "m1", { text: "hi" });
		const b = await encryptJSON(r, "message", "m1", { text: "hi" });
		expect(a.payload).not.toBe(b.payload);
	});
});

describe("team content", () => {
	it("round-trips and is bound to its row, kind and team", async () => {
		const r = await ring();
		const sealed = await encryptJSON(r, "roadmap", "row-a", { title: "Ship Ticho" });
		expect(sealed.payload).not.toContain("Ticho");
		await expect(decryptJSON(r, "roadmap", "row-a", sealed)).resolves.toEqual({ title: "Ship Ticho" });
		await expect(decryptJSON(r, "roadmap", "row-b", sealed)).rejects.toThrow();
		await expect(decryptJSON(r, "message", "row-a", sealed)).rejects.toThrow();
		const other = await buildKeyring("22222222-2222-4222-8222-222222222222", r.raw);
		await expect(decryptJSON(other, "roadmap", "row-a", sealed)).rejects.toThrow();
	});

	it("cannot be read with an old key after rotation, and a changed key_version fails", async () => {
		const r = await ring(2);
		const sealed = await encryptJSON(r, "message", "m", { text: "after rotation" });
		expect(sealed.key_version).toBe(2);
		const oldOnly = await buildKeyring(TEAM, new Map([[1, r.raw.get(1)!]]));
		await expect(decryptJSON(oldOnly, "message", "m", sealed)).rejects.toThrow();
		await expect(decryptJSON(r, "message", "m", { ...sealed, key_version: 1 })).rejects.toThrow();
	});
});

describe("key wrapping", () => {
	it("only the recipient can unwrap, and only for the same purpose", async () => {
		const alice = await createUserKeys((await derivePasswordKeys("a@x.y", "alice pass", ROUNDS)).vaultKey);
		const bob = await createUserKeys((await derivePasswordKeys("b@x.y", "bob pass", ROUNDS)).vaultKey);
		const teamKey = newTeamKey();
		const aad = teamKeyAad(TEAM, 1, "alice");
		const wrapped = await wrapForUser(teamKey, alice.publicKey, aad);
		expect(await unwrapForMe(wrapped, alice.privateKey, aad)).toEqual(teamKey);
		await expect(unwrapForMe(wrapped, bob.privateKey, aad)).rejects.toThrow();
		await expect(unwrapForMe(wrapped, alice.privateKey, teamKeyAad(TEAM, 1, "bob"))).rejects.toThrow();
	});
});

describe("invites", () => {
	it("hand over every key version, and the server's copy reveals neither secret nor proof", async () => {
		const r = await ring(3);
		const invite = await createInvite(r);
		const [id, secret] = invite.token.split(".");
		expect(id).toBe(invite.id);
		expect(invite.wrappedKeys).not.toContain(secret);
		expect(invite.proofHash).toMatch(/^\\x[0-9a-f]{64}$/);

		const opened = await openInviteToken(invite.token);
		expect(invite.proofHash).not.toContain(opened.proof); // server stores the hash, not the proof
		const keys = await readInviteKeys(opened, TEAM, invite.wrappedKeys);
		expect([...keys.keys()].sort()).toEqual([1, 2, 3]);
		expect(keys.get(3)).toEqual(r.raw.get(3));
	});

	it("fail with a wrong secret or another team", async () => {
		const r = await ring();
		const invite = await createInvite(r);
		const forged = await openInviteToken(`${invite.id}.${toB64(newTeamKey())}`);
		await expect(readInviteKeys(forged, TEAM, invite.wrappedKeys)).rejects.toThrow();
		const opened = await openInviteToken(invite.token);
		await expect(
			readInviteKeys(opened, "22222222-2222-4222-8222-222222222222", invite.wrappedKeys)
		).rejects.toThrow();
	});

	it("rejects malformed links", async () => {
		await expect(openInviteToken("nonsense")).rejects.toThrow();
		await expect(openInviteToken(`${TEAM}.short`)).rejects.toThrow();
	});
});
