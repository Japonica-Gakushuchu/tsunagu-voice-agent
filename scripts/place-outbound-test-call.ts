import "dotenv/config";

import twilio from "twilio";

const E164_PHONE_NUMBER = /^\+[1-9]\d{7,14}$/;

function requireEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function main(): Promise<void> {
  if (process.env.TSUNAGU_CONFIRM_OUTBOUND_TEST_CALL !== "YES") {
    throw new Error(
      "Set TSUNAGU_CONFIRM_OUTBOUND_TEST_CALL=YES for one explicit test call",
    );
  }

  const accountSid = requireEnvironment("TWILIO_ACCOUNT_SID");
  const authToken = requireEnvironment("TWILIO_AUTH_TOKEN");
  const publicBaseUrl = requireEnvironment("PUBLIC_BASE_URL").replace(/\/$/, "");
  const destinations = requireEnvironment("TWILIO_ALLOWED_PHONE_NUMBERS")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (destinations.length !== 1 || !E164_PHONE_NUMBER.test(destinations[0] ?? "")) {
    throw new Error("Outbound test requires exactly one valid allowlisted number");
  }

  const client = twilio(accountSid, authToken);
  const incomingNumbers = await client.incomingPhoneNumbers.list({ limit: 2 });
  if (incomingNumbers.length !== 1) {
    throw new Error("Outbound test requires exactly one Twilio incoming number");
  }
  const sourceNumber = incomingNumbers[0]?.phoneNumber;
  if (sourceNumber === undefined) {
    throw new Error("Twilio source number is unavailable");
  }

  const call = await client.calls.create({
    to: destinations[0] ?? "",
    from: sourceNumber,
    url: `${publicBaseUrl}/v1/twilio/voice`,
    method: "POST",
    timeout: 30,
    record: false,
  });
  console.info(
    JSON.stringify({ event: "outbound_test_call_requested", status: call.status }),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown outbound error";
  console.error(JSON.stringify({ event: "outbound_test_call_failed", message }));
  process.exitCode = 1;
});
