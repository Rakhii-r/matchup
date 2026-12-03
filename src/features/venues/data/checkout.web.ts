import type { CheckoutOrder, PaymentProof } from './checkout';
type Options = CheckoutOrder & {
  handler: (payment: PaymentProof) => void;
  modal: { ondismiss: () => void };
};
declare global {
  interface Window {
    Razorpay?: new (options: Options) => { open(): void };
  }
}
let scriptReady: Promise<void> | undefined;
export async function openCheckout(order: CheckoutOrder): Promise<PaymentProof> {
  if (!window.Razorpay) {
    scriptReady ??= new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve();
      script.onerror = () => {
        scriptReady = undefined;
        reject(new Error('Could not load Razorpay checkout.'));
      };
      document.head.appendChild(script);
    });
    await scriptReady;
  }
  const Checkout = window.Razorpay;
  if (!Checkout) throw new Error('Could not load Razorpay checkout.');
  return new Promise((resolve, reject) =>
    new Checkout({
      ...order,
      handler: resolve,
      modal: {
        ondismiss: () => reject(new Error('Checkout closed. Your hold expires in five minutes.')),
      },
    }).open(),
  );
}
