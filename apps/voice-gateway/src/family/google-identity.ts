import { OAuth2Client } from "google-auth-library";

export type VerifiedGoogleIdentity = { subject: string };

export interface GoogleIdentityVerifier {
  verify(idToken: string): Promise<VerifiedGoogleIdentity>;
}

export class GoogleIdTokenVerifier implements GoogleIdentityVerifier {
  readonly #client = new OAuth2Client();

  constructor(readonly audiences: readonly string[]) {}

  async verify(idToken: string): Promise<VerifiedGoogleIdentity> {
    const ticket = await this.#client.verifyIdToken({
      idToken,
      audience: [...this.audiences],
    });
    const subject = ticket.getPayload()?.sub;
    if (!subject) throw new Error("Google ID token has no subject");
    return { subject };
  }
}
