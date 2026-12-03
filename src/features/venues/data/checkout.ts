export interface CheckoutOrder {
  key: string;
  order_id: string;
  amount: number;
  currency: 'INR';
  name: string;
  description: string;
}
export interface PaymentProof {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}
export async function openCheckout(order: CheckoutOrder): Promise<PaymentProof> {
  // Load only when paying, so screens remain usable in builds without the native SDK.
  const checkout = await import('react-native-razorpay').catch(() => {
    throw new Error('Install the latest native app build to pay for a court.');
  });
  try {
    return await checkout.default.open(order);
  } catch (error) {
    const reason = error as { description?: string; message?: string };
    throw new Error(
      reason.description || reason.message || 'Checkout closed. Your hold expires in five minutes.',
    );
  }
}
