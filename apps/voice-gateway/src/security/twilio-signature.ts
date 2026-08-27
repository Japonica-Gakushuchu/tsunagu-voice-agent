import twilio from "twilio";

export type TwilioFormParameters = Record<string, string>;

export function validateTwilioSignature(input: {
  authToken: string;
  signature: string | undefined;
  url: string;
  parameters: TwilioFormParameters;
}): boolean {
  if (input.signature === undefined || input.signature.length === 0) {
    return false;
  }

  return twilio.validateRequest(
    input.authToken,
    input.signature,
    input.url,
    input.parameters,
  );
}

export function normalizeTwilioFormParameters(
  body: unknown,
): TwilioFormParameters | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return undefined;
  }

  const parameters: TwilioFormParameters = {};
  for (const [key, value] of Object.entries(body)) {
    if (typeof value !== "string") {
      return undefined;
    }
    parameters[key] = value;
  }
  return parameters;
}
