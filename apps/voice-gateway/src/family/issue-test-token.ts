import "dotenv/config";
import jwt from "jsonwebtoken";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

const secret = process.env.FAMILY_JWT_SECRET;
const familyId = option("--family-id");
const personId = option("--person-id");
if (!secret || !familyId || !personId) {
  throw new Error("FAMILY_JWT_SECRET, --family-id and --person-id are required");
}
const issuer = process.env.FAMILY_JWT_ISSUER ?? "tsunagu-family-auth";
const audience = process.env.FAMILY_JWT_AUDIENCE ?? "tsunagu-voice-family-api";
console.log(jwt.sign(
  { family_id: familyId, role: "child" },
  secret,
  { algorithm: "HS256", subject: personId, issuer, audience, expiresIn: "15m" },
));
