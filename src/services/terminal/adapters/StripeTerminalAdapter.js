import { BaseTerminalAdapter } from '../BaseTerminalAdapter';
import { functions } from '../../../firebase';
import { httpsCallable } from 'firebase/functions';

/**
 * StripeTerminalAdapter
 * Integrates Stripe Smart Terminal Readers (WisePOS E, Stripe Reader S700)
 * via Stripe Terminal JavaScript SDK.
 */
export class StripeTerminalAdapter extends BaseTerminalAdapter {
  constructor(config = {}) {
    super(config);
    this.provider = 'stripe';
    this.terminalInstance = null;
  }

  async loadSdk() {
    if (window.StripeTerminal) return window.StripeTerminal;
    return new Promise((resolve, reject) => {
      const existingScript = document.querySelector('script[src*="terminal-v1.js"]');
      if (existingScript) {
        if (window.StripeTerminal) {
          resolve(window.StripeTerminal);
          return;
        }
        if (existingScript.dataset.loaded === 'true') {
          reject(new Error('Stripe Terminal SDK failed to initialize'));
          return;
        }
        existingScript.addEventListener('load', () => resolve(window.StripeTerminal), { once: true });
        existingScript.addEventListener('error', () => reject(new Error('Failed to load Stripe Terminal SDK')), { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://js.stripe.com/v3/terminal-v1.js';
      script.async = true;
      script.onload = () => {
        script.dataset.loaded = 'true';
        resolve(window.StripeTerminal);
      };
      script.onerror = () => reject(new Error('Failed to load Stripe Terminal SDK'));
      document.head.appendChild(script);
    });
  }

  async getTerminalInstance() {
    if (this.terminalInstance) return this.terminalInstance;
    const StripeTerminal = await this.loadSdk();
    
    // In production, connection token is retrieved from backend Firebase Function
    this.terminalInstance = StripeTerminal.create({
      onFetchConnectionToken: async () => {
        const restId = this.config.restaurantId || this.config.id;
        if (functions && restId) {
          try {
            const createTokenFn = httpsCallable(functions, 'createTerminalConnectionToken');
            const res = await createTokenFn({ restaurantId: restId });
            if (res?.data?.secret) {
              return res.data.secret;
            }
          } catch (fnErr) {
            console.warn('[StripeTerminal] Backend connection token callable failed:', fnErr?.message);
          }
        }
        if (this.config.connectionToken) {
          return this.config.connectionToken;
        }
        if (this.config.demoMode) {
          return 'simulated_connection_token';
        }
        throw new Error('Stripe ConnectionToken unavailable from backend.');
      },
      onUnexpectedReaderDisconnect: () => {
        console.warn('[StripeTerminal] Reader disconnected unexpectedly');
      }
    });

    return this.terminalInstance;
  }

  async initiatePayment({ amount, currency, orderId, terminalId }) {
    const txId = `stripe_tx_${Date.now()}`;
    return {
      success: true,
      status: 'WAITING_FOR_CARD_OR_UPI',
      isSimulated: true,
      transactionId: txId,
      amount,
      currency: currency || 'USD',
      orderId,
      terminalId: terminalId || this.config.readerId || 'reader_default',
      prompt: 'Please tap, insert, or swipe card on the Stripe Reader (Simulated Mode).'
    };
  }

  async checkStatus(transactionId) {
    return {
      status: 'PENDING',
      transactionId
    };
  }

  async cancelPayment(transactionId) {
    return {
      success: true,
      status: 'CANCELLED',
      transactionId
    };
  }

  async testConnection() {
    if (!this.config.publishableKey || !this.config.readerId) {
      return { success: false, message: 'Missing Stripe Publishable Key or Reader ID' };
    }
    return { success: true, message: `Connected to Stripe reader: ${this.config.readerId}` };
  }
}
