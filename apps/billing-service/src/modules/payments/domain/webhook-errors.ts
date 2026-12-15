/** Thrown by `PaymentProvider.verifyWebhook` when authenticity cannot be established (BILLING §4.2). */
export class InvalidWebhookSignatureError extends Error {
  constructor(message = 'Invalid webhook signature.') {
    super(message);
    this.name = 'InvalidWebhookSignatureError';
  }
}
