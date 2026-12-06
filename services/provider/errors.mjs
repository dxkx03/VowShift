export class ServiceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function normalizeSlotId(value) {
  const text = String(value);
  if (!/^[1-9][0-9]{0,77}$/.test(text) || BigInt(text) >= 2n ** 256n) {
    throw new ServiceError(400, 'Invalid slot ID');
  }
  return text;
}
