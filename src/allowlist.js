// The complete list of Fortnox resources this gateway will ever request.
// Anything not matching an entry here is rejected before a token is fetched.

const COMMON_QUERY = [
  'page',
  'limit',
  'offset',
  'sortby',
  'sortorder',
  'filter',
  'lastmodified',
  'fromdate',
  'todate',
];

const ENDPOINTS = [
  {
    name: 'supplierinvoices',
    pattern: /^\/3\/supplierinvoices(?:\/[^/]+)?$/,
    query: ['suppliernumber', 'givennumber', 'invoicenumber', 'projectnumber', 'costcenter'],
  },
  {
    name: 'supplierinvoicefileconnections',
    pattern: /^\/3\/supplierinvoicefileconnections$/,
    query: ['supplierinvoicenumber', 'fileid', 'invoicenumber'],
  },
  {
    name: 'supplierinvoicepayments',
    pattern: /^\/3\/supplierinvoicepayments(?:\/[^/]+)?$/,
    query: ['invoicenumber', 'suppliernumber', 'paymentdate'],
  },
  {
    name: 'suppliers',
    pattern: /^\/3\/suppliers(?:\/[^/]+)?$/,
    query: ['name', 'suppliernumber', 'organisationnumber'],
  },
  {
    name: 'vouchers',
    pattern: /^\/3\/vouchers(?:\/[^/]+\/[^/]+)?$/,
    query: ['voucherseries', 'vouchernumber', 'projectnumber', 'costcenter'],
  },
  {
    name: 'archive',
    pattern: /^\/3\/archive$/,
    query: ['fileid', 'folderid', 'path'],
  },
  {
    name: 'companyinformation',
    pattern: /^\/3\/companyinformation$/,
    query: [],
  },
];

/**
 * Resolve a request path to an allowed endpoint.
 * Returns { name, params } where params is the subset of query keys allowed
 * for that endpoint, or null when the path is not on the allowlist.
 */
export function resolveEndpoint(pathname) {
  if (typeof pathname !== 'string' || pathname.includes('..') || pathname.includes('//')) {
    return null;
  }
  for (const endpoint of ENDPOINTS) {
    if (endpoint.pattern.test(pathname)) {
      return { name: endpoint.name, params: new Set([...COMMON_QUERY, ...endpoint.query]) };
    }
  }
  return null;
}

export function filterQuery(searchParams, allowedParams) {
  const filtered = new URLSearchParams();
  for (const [key, value] of searchParams) {
    if (allowedParams.has(key)) filtered.append(key, value);
  }
  return filtered;
}

export function listEndpoints() {
  return ENDPOINTS.map((endpoint) => endpoint.name);
}
