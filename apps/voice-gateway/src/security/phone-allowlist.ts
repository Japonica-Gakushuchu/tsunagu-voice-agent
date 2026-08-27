export class PhoneNumberAllowlist {
  readonly #allowedPhoneNumbers: ReadonlySet<string>;

  constructor(allowedPhoneNumbers: ReadonlySet<string>) {
    this.#allowedPhoneNumbers = new Set(allowedPhoneNumbers);
  }

  allows(phoneNumber: string | undefined): boolean {
    return phoneNumber !== undefined && this.#allowedPhoneNumbers.has(phoneNumber);
  }
}
