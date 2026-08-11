export class BadCredentialsError extends Error {
  constructor() { super('bad_credentials'); this.name = 'BadCredentialsError'; }
}

export class RegistrationClosedError extends Error {
  constructor() { super('registration_closed'); this.name = 'RegistrationClosedError'; }
}

export class PasswordTooShortError extends Error {
  constructor(public readonly minLength: number) {
    super(`password_too_short: min ${minLength}`);
    this.name = 'PasswordTooShortError';
  }
}

export class InvalidEmailError extends Error {
  constructor() { super('invalid_email'); this.name = 'InvalidEmailError'; }
}
