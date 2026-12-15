/** Narrow Stripe SDK surface exercised by parity and webhook signing tests. */

declare class Stripe {
  constructor(
    apiKey: string,
    config?: {
      apiVersion?: string;
      host?: string;
      maxNetworkRetries?: number;
      port?: number;
      protocol?: "http" | "https";
    },
  );
  balance: {
    retrieve: () => Promise<unknown>;
  };
  checkout: {
    sessions: {
      create: (params: Record<string, unknown>) => Promise<unknown>;
      retrieve: (id: string) => Promise<unknown>;
    };
  };
  paymentIntents: {
    retrieve: (id: string, params?: { expand?: string[] }) => Promise<unknown>;
  };
  refunds: {
    create: (params: {
      amount: number;
      payment_intent: string;
    }) => Promise<unknown>;
  };
  webhookEndpoints: {
    create: (params: Record<string, unknown>) => Promise<unknown>;
    del: (id: string) => Promise<unknown>;
    list: (params?: {
      limit?: number;
      starting_after?: string;
    }) => Promise<unknown>;
  };
  webhooks: {
    generateTestHeaderStringAsync: (params: {
      payload: string;
      secret: string;
      timestamp?: number;
    }) => Promise<string>;
  };
}

export default Stripe;
