export const TWILIO_MEDIA_STREAM_PATH = "/v1/twilio/media-stream";

export function createTwilioMediaStreamUrl(publicBaseUrl: string): string {
  const url = new URL(TWILIO_MEDIA_STREAM_PATH, publicBaseUrl);
  url.protocol = "wss:";
  return url.toString();
}
