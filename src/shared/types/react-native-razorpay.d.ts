declare module 'react-native-razorpay' {
  const checkout: {
    open(
      order: import('@features/venues/data/checkout').CheckoutOrder,
    ): Promise<import('@features/venues/data/checkout').PaymentProof>;
  };
  export default checkout;
}
