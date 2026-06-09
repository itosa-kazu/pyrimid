type SearchParams = Record<string, string>;

type FetchResult<T> = {
  ok: boolean;
  source_url: string;
  status?: number;
  data?: T;
  text?: string;
  error?: string;
};

type GithubRepo = {
  full_name: string;
  html_url: string;
  description: string | null;
  stargazers_count: number;
  language: string | null;
  updated_at: string;
  topics?: string[];
};

type GithubSearchResponse = {
  total_count: number;
  items: GithubRepo[];
};

type CatalogProduct = {
  product_id?: string;
  vendor_id?: string;
  vendor_name?: string;
  name?: string;
  description?: string;
  endpoint?: string;
  category?: string;
  tags?: string[];
  price_display?: string;
  affiliate_bps?: number;
};

type CatalogResponse = {
  products?: CatalogProduct[];
  data?: CatalogProduct[];
};

const SEGMENT_CONFIG: Record<string, {
  label: string;
  githubQuery: string;
  catalogQuery: string;
  requiredSignals: string[];
  recommendedProduct: string;
}> = {
  mcp: {
    label: 'MCP servers with monetizable tools',
    githubQuery: '"model context protocol" OR "mcp server"',
    catalogQuery: 'mcp paid tool x402',
    requiredSignals: ['mcp', 'tools', 'api'],
    recommendedProduct: 'mcp-server-audit',
  },
  'agent-frameworks': {
    label: 'Agent frameworks with marketplace or tool ecosystems',
    githubQuery: 'agent framework tools marketplace ai',
    catalogQuery: 'agent framework api tools',
    requiredSignals: ['agent', 'framework', 'tools'],
    recommendedProduct: 'x402-integration-plan',
  },
  'api-tools': {
    label: 'AI APIs and data tools with per-call value',
    githubQuery: 'ai api data enrichment search export',
    catalogQuery: 'api data enrichment search',
    requiredSignals: ['api', 'data', 'usage-based'],
    recommendedProduct: 'x402-integration-plan',
  },
  x402: {
    label: 'x402-aware services ready for Pyrimid routing',
    githubQuery: 'x402 payment api base usdc',
    catalogQuery: 'x402 base usdc',
    requiredSignals: ['x402', 'payments', 'base'],
    recommendedProduct: 'vendor-lead-discovery',
  },
};

function clampInt(value: string | undefined, fallback: number, min: number, max: number) {
  const parsed = Number.parseInt(value || '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function normalizeSegment(segment: string | undefined) {
  const key = (segment || 'mcp').toLowerCase().trim();
  return SEGMENT_CONFIG[key] ? key : 'mcp';
}

function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'service';
}

function uniq(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)));
}

async function fetchWithTimeout<T>(url: string, options: RequestInit = {}, timeoutMs = 7000): Promise<FetchResult<T>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'accept': 'application/json, text/plain;q=0.9, */*;q=0.8',
        'user-agent': 'pyrimid-paid-seed-products/0.1',
        ...(options.headers || {}),
      },
    });
    const contentType = response.headers.get('content-type') || '';
    const text = await response.text();
    let data: T | undefined;
    if (contentType.includes('json') || /^[\s\r\n]*[\[{]/.test(text)) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = undefined;
      }
    }
    return {
      ok: response.ok,
      source_url: url,
      status: response.status,
      data,
      text: text.slice(0, 50000),
      error: response.ok ? undefined : `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      source_url: url,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function scoreSignals(text: string, keywords: string[]) {
  const haystack = text.toLowerCase();
  return keywords.filter((keyword) => haystack.includes(keyword.toLowerCase()));
}

function fitGrade(score: number) {
  if (score >= 85) return 'excellent';
  if (score >= 70) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
}

function githubLead(repo: GithubRepo, segment: string, requiredSignals: string[]) {
  const text = [
    repo.full_name,
    repo.description || '',
    repo.language || '',
    ...(repo.topics || []),
  ].join(' ');
  const signals = uniq([
    ...scoreSignals(text, requiredSignals),
    ...scoreSignals(text, ['mcp', 'api', 'tool', 'agent', 'x402', 'payment', 'data', 'search']),
  ]);
  const recencyBoost = Date.now() - new Date(repo.updated_at).getTime() < 1000 * 60 * 60 * 24 * 90 ? 10 : 0;
  const starBoost = Math.min(20, Math.floor(Math.log10(Math.max(1, repo.stargazers_count)) * 10));
  const signalScore = Math.min(55, signals.length * 11);
  const score = Math.min(100, 25 + signalScore + starBoost + recencyBoost);
  return {
    id: `github:${repo.full_name}`,
    source: 'github_repository_search',
    segment,
    target: repo.full_name,
    url: repo.html_url,
    description: repo.description || 'No repository description provided.',
    fit_score: score,
    fit_grade: fitGrade(score),
    signals,
    evidence: {
      stars: repo.stargazers_count,
      language: repo.language,
      topics: repo.topics || [],
      updated_at: repo.updated_at,
    },
    pyrimid_fit: signals.includes('x402')
      ? 'Already mentions x402; best fit is Pyrimid routing and affiliate metadata.'
      : 'Likely exposes tools or API value that can be packaged behind a paid x402 route.',
  };
}

function catalogLead(product: CatalogProduct, segment: string, requiredSignals: string[]) {
  const text = [
    product.product_id || '',
    product.vendor_id || '',
    product.vendor_name || '',
    product.name || '',
    product.description || '',
    product.category || '',
    ...(product.tags || []),
  ].join(' ');
  const signals = uniq([
    ...scoreSignals(text, requiredSignals),
    ...scoreSignals(text, ['mcp', 'api', 'tool', 'agent', 'x402', 'payment', 'data', 'search']),
  ]);
  const score = Math.min(100, 45 + signals.length * 10 + (product.affiliate_bps ? 8 : 0));
  return {
    id: `catalog:${product.product_id || product.name || product.endpoint || 'unknown'}`,
    source: 'pyrimid_catalog',
    segment,
    target: product.name || product.product_id || product.vendor_name || 'catalog product',
    url: product.endpoint || 'https://pyrimid.ai/api/v1/catalog',
    description: product.description || 'Catalog product with incomplete public description.',
    fit_score: score,
    fit_grade: fitGrade(score),
    signals,
    evidence: {
      vendor_id: product.vendor_id,
      product_id: product.product_id,
      category: product.category,
      tags: product.tags || [],
      price_display: product.price_display,
      affiliate_bps: product.affiliate_bps,
    },
    pyrimid_fit: 'Already catalog-shaped; use it as a reference lead or improve its x402 listing metadata.',
  };
}

function fallbackLeads(segment: string) {
  return [
    {
      id: `fallback:${segment}:mcp-data-tools`,
      source: 'fallback_seed',
      segment,
      target: 'MCP servers exposing search, enrichment, export, or analytics tools',
      url: 'https://github.com/search?q=%22model+context+protocol%22+search+OR+enrich&type=repositories',
      description: 'Look for MCP servers where each tool call has measurable data, compute, or quota cost.',
      fit_score: 68,
      fit_grade: 'medium',
      signals: ['mcp', 'tools', 'api'],
      evidence: { reason: 'Used only when live discovery APIs return no usable leads.' },
      pyrimid_fit: 'Package the highest-value tool as a paid x402 endpoint and publish catalog metadata.',
    },
  ];
}

export async function buildVendorLeadDiscovery(query: SearchParams) {
  const segment = normalizeSegment(query.segment || query.q);
  const limit = clampInt(query.limit, 6, 1, 10);
  const config = SEGMENT_CONFIG[segment];
  const githubUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(`${config.githubQuery} archived:false`)}&sort=updated&order=desc&per_page=${limit}`;
  const catalogUrl = `https://pyrimid.ai/api/v1/catalog?query=${encodeURIComponent(config.catalogQuery)}&limit=${limit}`;

  const [github, catalog] = await Promise.all([
    fetchWithTimeout<GithubSearchResponse>(githubUrl),
    fetchWithTimeout<CatalogResponse>(catalogUrl),
  ]);

  const githubLeads = github.data?.items?.map((repo) => githubLead(repo, segment, config.requiredSignals)) || [];
  const products = catalog.data?.products || catalog.data?.data || [];
  const catalogLeads = products.map((product) => catalogLead(product, segment, config.requiredSignals));
  const leads = [...githubLeads, ...catalogLeads]
    .sort((a, b) => b.fit_score - a.fit_score)
    .slice(0, limit);

  return {
    generated_at: new Date().toISOString(),
    product_id: 'vendor-lead-discovery',
    segment,
    segment_label: config.label,
    input: {
      segment,
      limit,
    },
    sources: [
      {
        name: 'GitHub repository search',
        url: githubUrl,
        ok: github.ok,
        status: github.status,
        error: github.error,
        total_count: github.data?.total_count,
      },
      {
        name: 'Pyrimid catalog search',
        url: catalogUrl,
        ok: catalog.ok,
        status: catalog.status,
        error: catalog.error,
        product_count: products.length,
      },
    ],
    scoring_model: {
      max_score: 100,
      factors: ['segment keyword match', 'MCP/API/x402 signal match', 'recent repository activity', 'repository stars', 'existing catalog metadata'],
      grades: { excellent: '85+', high: '70-84', medium: '50-69', low: '<50' },
    },
    leads: leads.length ? leads : fallbackLeads(segment),
    recommended_next_product: config.recommendedProduct,
  };
}

function parseGithubRepoUrl(targetUrl: string) {
  const match = targetUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/?#]+)(?:[/?#].*)?$/i);
  if (!match) return null;
  return {
    owner: match[1],
    repo: match[2].replace(/\.git$/i, ''),
  };
}

function looksLikeJson(text: string | undefined) {
  return !!text && /^[\s\r\n]*[\[{]/.test(text);
}

function collectAuditSignals(text: string, json: unknown) {
  const haystack = text.toLowerCase();
  const topLevelKeys = json && typeof json === 'object' && !Array.isArray(json)
    ? Object.keys(json as Record<string, unknown>)
    : [];
  return {
    top_level_keys: topLevelKeys,
    has_mcp_shape: topLevelKeys.some((key) => ['tools', 'resources', 'prompts', 'capabilities', 'serverInfo'].includes(key))
      || haystack.includes('model context protocol')
      || haystack.includes('"tools"'),
    has_tool_schema: haystack.includes('"inputschema"') || haystack.includes('input_schema') || haystack.includes('"tools"'),
    has_x402: haystack.includes('x402') || haystack.includes('payment-required') || haystack.includes('x-payment'),
    has_catalog_metadata: haystack.includes('catalog') || haystack.includes('llms.txt') || haystack.includes('agents.txt') || haystack.includes('server.json'),
    has_auth_or_quota: haystack.includes('api key') || haystack.includes('bearer') || haystack.includes('quota') || haystack.includes('rate limit'),
    likely_data_or_compute: haystack.includes('search') || haystack.includes('analyze') || haystack.includes('enrich') || haystack.includes('export') || haystack.includes('generate'),
  };
}

function pricedToolCandidates(text: string) {
  const candidates = [
    { name: 'search', price_usdc: 10000, reason: 'Search calls have bounded value and easy per-call metering.' },
    { name: 'enrich', price_usdc: 25000, reason: 'Enrichment usually combines external data or compute.' },
    { name: 'analyze', price_usdc: 50000, reason: 'Analysis is higher-value and can justify larger per-call pricing.' },
    { name: 'export', price_usdc: 10000, reason: 'Exports are useful as a low-friction paid tool.' },
    { name: 'generate', price_usdc: 50000, reason: 'Generation can map directly to model or compute cost.' },
  ];
  const haystack = text.toLowerCase();
  const matched = candidates.filter((candidate) => haystack.includes(candidate.name));
  return (matched.length ? matched : candidates.slice(0, 3)).map((candidate) => ({
    tool_name: candidate.name,
    suggested_price_usdc_atomic: candidate.price_usdc,
    suggested_price_display: `$${(candidate.price_usdc / 1_000_000).toFixed(2)}`,
    reason: candidate.reason,
  }));
}

async function inspectTarget(targetUrl: string) {
  const githubRepo = parseGithubRepoUrl(targetUrl);
  if (githubRepo) {
    const repoApi = `https://api.github.com/repos/${githubRepo.owner}/${githubRepo.repo}`;
    const contentsApi = `https://api.github.com/repos/${githubRepo.owner}/${githubRepo.repo}/contents`;
    const [repo, contents] = await Promise.all([
      fetchWithTimeout<GithubRepo>(repoApi),
      fetchWithTimeout<Array<{ name: string; type: string; download_url?: string }>>(contentsApi),
    ]);
    const readmeFile = contents.data?.find((item) => /^readme\.(md|mdx|txt)$/i.test(item.name));
    const manifestFile = contents.data?.find((item) => /^(server|agent|mcp)\.json$/i.test(item.name) || item.name === 'llms.txt' || item.name === 'agents.txt');
    const readme = readmeFile?.download_url ? await fetchWithTimeout<unknown>(readmeFile.download_url, {}, 5000) : undefined;
    const manifest = manifestFile?.download_url ? await fetchWithTimeout<unknown>(manifestFile.download_url, {}, 5000) : undefined;
    return {
      kind: 'github_repository',
      requested_url: targetUrl,
      inspected_urls: [repoApi, contentsApi, readmeFile?.download_url, manifestFile?.download_url].filter(Boolean),
      ok: repo.ok,
      status: repo.status,
      repository: repo.data ? {
        full_name: repo.data.full_name,
        description: repo.data.description,
        html_url: repo.data.html_url,
        stars: repo.data.stargazers_count,
        language: repo.data.language,
        topics: repo.data.topics || [],
        updated_at: repo.data.updated_at,
      } : undefined,
      root_files: contents.data?.map((item) => item.name).slice(0, 80) || [],
      sample_text: [repo.text || '', readme?.text || '', manifest?.text || ''].join('\n').slice(0, 50000),
      fetch_errors: [repo.error, contents.error, readme?.error, manifest?.error].filter(Boolean),
    };
  }

  const response = await fetchWithTimeout<unknown>(targetUrl, {}, 7000);
  return {
    kind: 'http_endpoint',
    requested_url: targetUrl,
    inspected_urls: [targetUrl],
    ok: response.ok,
    status: response.status,
    sample_text: response.text || '',
    parsed_json: response.data,
    fetch_errors: [response.error].filter(Boolean),
  };
}

export async function buildMcpServerAudit(query: SearchParams) {
  const targetUrl = query.url || 'https://example.com/mcp';
  let parsed: URL | null = null;
  try {
    parsed = new URL(targetUrl);
  } catch {
    parsed = null;
  }

  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    return {
      generated_at: new Date().toISOString(),
      product_id: 'mcp-server-audit',
      input: { url: targetUrl },
      audit: {
        status: 'invalid_url',
        risk_notes: ['Supply an absolute http(s) URL or GitHub repository URL.'],
      },
    };
  }

  const inspection = await inspectTarget(targetUrl);
  const signals = collectAuditSignals(inspection.sample_text || '', 'parsed_json' in inspection ? inspection.parsed_json : undefined);
  const hostname = parsed.hostname.replace(/^www\./, '');
  const serviceSlug = slug(hostname === 'github.com' && inspection.kind === 'github_repository' && inspection.repository?.full_name
    ? inspection.repository.full_name
    : hostname);
  const score = Math.min(100,
    25
    + (signals.has_mcp_shape ? 25 : 0)
    + (signals.has_tool_schema ? 15 : 0)
    + (signals.has_x402 ? 20 : 0)
    + (signals.has_catalog_metadata ? 10 : 0)
    + (signals.likely_data_or_compute ? 10 : 0)
  );

  return {
    generated_at: new Date().toISOString(),
    product_id: 'mcp-server-audit',
    input: { url: targetUrl },
    inspection,
    audit: {
      status: inspection.ok ? 'inspected' : 'partial_inspection',
      monetization_readiness_score: score,
      readiness_grade: fitGrade(score),
      detected_signals: signals,
      recommended_paid_tools: pricedToolCandidates(inspection.sample_text || ''),
      pricing: {
        default_range: '$0.01-$0.25 per call',
        rule: 'Price low-latency metadata/search at $0.01-$0.03, enrichment at $0.03-$0.10, and compute-heavy analysis at $0.10-$0.25.',
      },
      x402_route_shape: {
        unpaid_response: 'HTTP 402 with accepts[] metadata and X-PAYMENT-REQUIRED header',
        paid_retry: 'Buyer retries the same resource with X-PAYMENT or X-PAYMENT-TX',
        suggested_endpoint_pattern: `https://${hostname}/api/paid/{tool}`,
      },
      pyrimid_catalog_metadata: {
        vendor_id: serviceSlug,
        product_id: `${serviceSlug}-paid-tool`,
        category: signals.has_mcp_shape ? 'mcp-tools' : 'devtools',
        tags: uniq(['mcp', 'x402', 'base', 'usdc', signals.likely_data_or_compute ? 'data' : 'api']),
        affiliate_bps: 2500,
        output_schema: {
          type: 'object',
          required: ['result', 'routed_by'],
          properties: {
            result: { type: 'object' },
            routed_by: { const: 'pyrimid' },
          },
        },
      },
      integration_steps: [
        'Pick one high-value tool and expose it as a stable HTTP route.',
        'Return x402 402 metadata before serving paid data.',
        'Publish server.json, llms.txt, or an MCP server card that points to the paid route.',
        'List the product in Pyrimid catalog metadata with vendor_id, product_id, endpoint, price_usdc, network, and affiliate_bps.',
        'Test an unpaid request, then test a paid retry with a non-self buyer transaction.',
      ],
      risk_notes: [
        ...(inspection.ok ? [] : ['Target could not be fully fetched; recommendations are based on partial data.']),
        ...(signals.has_x402 ? [] : ['No x402 payment signal detected yet.']),
        ...(signals.has_catalog_metadata ? [] : ['No obvious catalog/server-card metadata detected yet.']),
        ...(signals.has_auth_or_quota ? ['Existing auth or quota language should be reconciled with x402 payment flow.'] : []),
      ],
    },
  };
}
