export function resamplePcm16Mono16kTo24k(input: Buffer): Buffer {
  if (input.length === 0 || input.length % 2 !== 0) {
    throw new Error("PCM16 input must contain complete samples");
  }

  const inputSamples = input.length / 2;
  const outputSamples = Math.floor((inputSamples * 3) / 2);
  const output = Buffer.allocUnsafe(outputSamples * 2);

  for (let outputIndex = 0; outputIndex < outputSamples; outputIndex += 1) {
    const sourcePosition = outputIndex * (2 / 3);
    const leftIndex = Math.floor(sourcePosition);
    const rightIndex = Math.min(leftIndex + 1, inputSamples - 1);
    const fraction = sourcePosition - leftIndex;
    const left = input.readInt16LE(leftIndex * 2);
    const right = input.readInt16LE(rightIndex * 2);
    const sample = Math.round(left + (right - left) * fraction);
    output.writeInt16LE(
      Math.max(-32_768, Math.min(32_767, sample)),
      outputIndex * 2,
    );
  }

  return output;
}
