export const PLATFORM_META = {
  talabat: {
    name: 'Talabat',
    emoji: '🟧',
    color: '#ff5a00',
    bg: '#fff4ed',
    region: 'Qatar & GCC',
    currencies: ['QAR', 'AED', 'SAR', 'KWD', 'BHD', 'OMR', 'EGP', 'JOD'],
    countries: ['Qatar', 'United Arab Emirates', 'Saudi Arabia', 'Kuwait', 'Bahrain', 'Oman', 'Egypt', 'Jordan', 'QA', 'AE', 'SA', 'KW', 'BH', 'OM', 'EG', 'JO'],
    fields: [
      { key: 'restaurantId', label: 'Talabat Restaurant / Chain ID', placeholder: 'e.g. 123456' },
      { key: 'storeId', label: 'Branch / Store Code (Optional)', placeholder: 'e.g. DOH-001' },
      { key: 'contactEmail', label: 'Registered Partner Email', placeholder: 'owner@restaurant.com' }
    ]
  },
  snoonu: {
    name: 'Snoonu',
    emoji: '🔴',
    color: '#e30613',
    bg: '#fdefef',
    region: 'Qatar',
    currencies: ['QAR'],
    countries: ['Qatar', 'QA'],
    fields: [
      { key: 'merchantId', label: 'Snoonu Merchant ID', placeholder: 'e.g. SN-4821' },
      { key: 'branchId', label: 'Branch ID', placeholder: 'e.g. BR-01' },
      { key: 'contactEmail', label: 'Registered Partner Email', placeholder: 'owner@restaurant.com' }
    ]
  },
  rafeeq: {
    name: 'Rafeeq',
    emoji: '🟣',
    color: '#5c1d8c',
    bg: '#f5effa',
    region: 'Qatar',
    currencies: ['QAR'],
    countries: ['Qatar', 'QA'],
    fields: [
      { key: 'vendorId', label: 'Vendor / Branch ID', placeholder: 'e.g. RF-902' },
      { key: 'contactEmail', label: 'Registered Partner Email', placeholder: 'owner@restaurant.com' }
    ]
  },
  jahez: {
    name: 'Jahez',
    emoji: '🟨',
    color: '#ffb300',
    bg: '#fffbf0',
    region: 'KSA & GCC',
    currencies: ['SAR', 'BHD', 'KWD', 'QAR', 'AED'],
    countries: ['Saudi Arabia', 'Bahrain', 'Kuwait', 'Qatar', 'United Arab Emirates', 'SA', 'BH', 'KW', 'QA', 'AE'],
    fields: [
      { key: 'branchId', label: 'Jahez Branch Code', placeholder: 'e.g. JHZ-104' },
      { key: 'contactEmail', label: 'Registered Partner Email', placeholder: 'owner@restaurant.com' }
    ]
  },
  deliveroo: {
    name: 'Deliveroo',
    emoji: '🦘',
    color: '#00cdbc',
    bg: '#eefcfb',
    region: 'UAE, Qatar & Global',
    currencies: ['AED', 'QAR', 'KWD', 'GBP', 'EUR', 'SGD', 'HKD', 'AUD'],
    countries: ['United Kingdom', 'United Arab Emirates', 'Qatar', 'Kuwait', 'France', 'Ireland', 'Singapore', 'Hong Kong', 'Australia', 'GB', 'UK', 'AE', 'QA', 'KW', 'FR', 'IE', 'SG', 'HK', 'AU'],
    fields: [
      { key: 'restaurantId', label: 'Deliveroo Restaurant ID', placeholder: 'e.g. 492810' },
      { key: 'contactEmail', label: 'Registered Partner Email', placeholder: 'owner@restaurant.com' }
    ]
  },
  ubereats: {
    name: 'Uber Eats',
    emoji: '🚗',
    color: '#06c167',
    bg: '#eefaf3',
    region: 'Global',
    isGlobal: true,
    authType: 'oauth',
    currencies: ['USD', 'CAD', 'GBP', 'EUR', 'INR', 'AED', 'AUD', 'NZD', 'JPY', 'ZAR'],
    countries: ['United States', 'Canada', 'United Kingdom', 'India', 'United Arab Emirates', 'Australia', 'New Zealand', 'France', 'Spain', 'Germany', 'US', 'CA', 'GB', 'UK', 'IN', 'AE', 'AU', 'NZ', 'FR', 'ES', 'DE'],
    fields: [
      { key: 'storeId', label: 'Uber Eats Store ID (Auto-filled via OAuth)', placeholder: 'e.g. uber_store_uuid_...' }
    ]
  },
  zomato: {
    name: 'Zomato',
    emoji: '🍕',
    color: '#e23744',
    bg: '#fdefef',
    region: 'India & UAE',
    currencies: ['INR', 'AED'],
    countries: ['India', 'United Arab Emirates', 'IN', 'AE'],
    fields: [
      { key: 'restaurantId', label: 'Zomato Restaurant ID', placeholder: 'e.g. 19847261 (from Zomato Partner app)' },
      { key: 'contactPhone', label: 'Registered Outlet Email or Phone', placeholder: 'e.g. owner@restaurant.com or +91...' }
    ]
  },
  swiggy: {
    name: 'Swiggy',
    emoji: '🟠',
    color: '#fc8019',
    bg: '#fff5ed',
    region: 'India',
    currencies: ['INR'],
    countries: ['India', 'IN'],
    fields: [
      { key: 'restaurantId', label: 'Swiggy Restaurant ID', placeholder: 'e.g. 549201 (from Swiggy Partner app)' },
      { key: 'contactPhone', label: 'Registered Outlet Email or Phone', placeholder: 'e.g. owner@restaurant.com or +91...' }
    ]
  }
};

export const ALL_PLATFORMS = Object.keys(PLATFORM_META);

export function isPlatformRelevantToRestaurant(platformId, restaurant, integrations = {}) {
  // If active or configured, always treat as relevant
  const config = integrations?.[platformId] || {};
  if (
    config.enabled === true ||
    config.connectionStatus === 'connected' ||
    config.connectionStatus === 'pending_approval' ||
    config.restaurantId ||
    config.storeId ||
    config.apiKey ||
    config.clientId ||
    config.vendorId ||
    config.merchantId
  ) {
    return true;
  }

  const meta = PLATFORM_META[platformId];
  if (!meta) return false;
  if (meta.isGlobal) return true;

  const restCurrency = (restaurant?.currency || 'INR').toUpperCase().trim();
  const restCountry = (restaurant?.country || '').toLowerCase().trim();

  // Match by currency
  if (meta.currencies && meta.currencies.includes(restCurrency)) return true;

  // Match by country
  if (restCountry && meta.countries && meta.countries.some(c => c.toLowerCase() === restCountry)) return true;

  return false;
}
