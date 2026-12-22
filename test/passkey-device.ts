// A stand-in for a phone's passkey (WebAuthn, ES256): it makes a key and signs what a browser or
// Android would. Everything a test may want to get wrong can be changed. Not a test file.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest();

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const HAS_CREDENTIAL = 0x40;

/** CBOR's header of a byte string up to 65,535 bytes. */
const cborBytes = (bytes: Uint8Array) => {
  const { length } = bytes;
  const head =
    length < 24
      ? [0x40 + length]
      : length < 256
        ? [0x58, length]
        : [0x59, length >> 8, length & 0xff];
  return Buffer.concat([Buffer.from(head), bytes]);
};
const cborText = (text: string) =>
  Buffer.concat([Buffer.from([0x60 + text.length]), Buffer.from(text)]);

export interface Circumstances {
  /** The page or app it is used in. */
  origin: string;
  rpId: string;
  /** Whether Didi's fingerprint, face or screen lock was checked. */
  verified?: boolean;
  /** The device's count of uses to send, in place of the next one. */
  counter?: number;
}

export function createDevice() {
  const id = randomBytes(16);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x = "", y = "" } = publicKey.export({ format: "jwk" });
  // A COSE key: type 2 (elliptic curve), algorithm -7 (ES256), curve 1 (P-256), x and y.
  const coseKey = Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]),
    cborBytes(Buffer.from(x, "base64url")),
    Buffer.from([0x22]),
    cborBytes(Buffer.from(y, "base64url")),
  ]);
  let uses = 0;

  function parts(
    type: "webauthn.create" | "webauthn.get",
    challenge: string,
    { origin, rpId, verified = true, counter = ++uses }: Circumstances,
  ) {
    const flags =
      USER_PRESENT |
      (verified ? USER_VERIFIED : 0) |
      (type === "webauthn.create" ? HAS_CREDENTIAL : 0);
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    return {
      clientData: Buffer.from(JSON.stringify({ type, challenge, origin })),
      authenticatorData: Buffer.concat([sha256(rpId), Buffer.from([flags]), count]),
    };
  }
  const answer = (response: Record<string, unknown>) => ({
    id: base64url(id),
    rawId: base64url(id),
    type: "public-key",
    clientExtensionResults: {},
    response,
  });

  return {
    id: base64url(id),
    register(challenge: string, circumstances: Circumstances) {
      const { clientData, authenticatorData } = parts(
        "webauthn.create",
        challenge,
        circumstances,
      );
      const credential = Buffer.concat([
        authenticatorData,
        Buffer.alloc(16),
        Buffer.from([0, id.length]),
        id,
        coseKey,
      ]);
      const attestation = Buffer.concat([
        Buffer.from([0xa3]),
        cborText("fmt"),
        cborText("none"),
        cborText("attStmt"),
        Buffer.from([0xa0]),
        cborText("authData"),
        cborBytes(credential),
      ]);
      return answer({
        clientDataJSON: base64url(clientData),
        attestationObject: base64url(attestation),
        transports: ["internal"],
      });
    },
    signIn(challenge: string, circumstances: Circumstances) {
      const { clientData, authenticatorData } = parts(
        "webauthn.get",
        challenge,
        circumstances,
      );
      const signed = Buffer.concat([authenticatorData, sha256(clientData)]);
      return answer({
        clientDataJSON: base64url(clientData),
        authenticatorData: base64url(authenticatorData),
        signature: base64url(sign("sha256", signed, privateKey)),
      });
    },
  };
}
