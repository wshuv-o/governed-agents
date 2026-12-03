// A small typed client for the governed-agents API.
// Every failure becomes an ApiError with a `kind`, so screens can react to the
// kind (sign in again, review again) instead of parsing status codes.

export type Config = {
  baseUrl: string; // e.g. https://agents.example.com
  apiKey: string; // sent as X-API-Key
  operator: string; // sent as X-Operator; recorded in the audit log
};

export type Tier = 'read_only' | 'drafts' | 'writes';

export type StagedAction = {
  id: string;
  tool: string;
  status: string;
  summary: string;
  args: Record<string, unknown>;
};

export type Evidence = {
  reads: { tool: string; items: number | null }[];
  issues_read: Record<string, string>; // issue id -> status the agent saw
  guard_rejections: string[]; // drafts the guards refused before this one was staged
};

export type Approval = {
  run_id: string;
  agent: string;
  owner: string | null;
  tier: Tier | null;
  step_up_required: boolean;
  status: string;
  staged_at: number | null; // unix seconds
  answer: string | null;
  actions_hash: string; // fingerprint of the staged actions; sent back when approving
  actions: StagedAction[];
  evidence: Evidence;
};

export type ErrorKind =
  | 'unauthorized' // 401: key is wrong or revoked -> sign in again
  | 'changed' // 409 / 412: run already decided, or its actions changed -> review again
  | 'refused' // 403: step-up confirmation missing, expired or already used
  | 'not_found'
  | 'bad_request'
  | 'server'
  | 'network';

export class ApiError extends Error {
  constructor(
    public kind: ErrorKind,
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function kindForStatus(status: number): ErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'refused';
  if (status === 404) return 'not_found';
  if (status === 409 || status === 412) return 'changed';
  if (status >= 500) return 'server';
  return 'bad_request';
}

const MESSAGES: Record<ErrorKind, string> = {
  unauthorized: 'Your key was not accepted. Please sign in again.',
  changed: 'This run changed. Review it again.',
  refused: 'The confirmation expired or was refused. Try again.',
  not_found: 'This run no longer exists.',
  bad_request: 'The server did not accept the request.',
  server: 'The server had a problem. Try again later.',
  network: 'Could not reach the server. Check the URL and your connection.',
};

export function userMessage(error: unknown): string {
  return error instanceof ApiError ? MESSAGES[error.kind] : 'Something went wrong.';
}

export type ApiClient = ReturnType<typeof createClient>;

export function createClient(config: Config, fetchImpl: typeof fetch = fetch) {
  const base = config.baseUrl.replace(/\/+$/, '');

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: {
          'X-API-Key': config.apiKey,
          'X-Operator': config.operator,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError('network', MESSAGES.network);
    }
    if (!response.ok) {
      const kind = kindForStatus(response.status);
      let detail = MESSAGES[kind];
      try {
        const json = await response.json();
        if (typeof json?.detail === 'string') detail = json.detail;
      } catch {
        // no JSON body; keep the generic message
      }
      throw new ApiError(kind, detail, response.status);
    }
    return (await response.json()) as T;
  }

  const run = (id: string) => `/v1/runs/${encodeURIComponent(id)}`;

  return {
    pendingApprovals: () => request<Approval[]>('GET', '/v1/approvals'),
    approval: (id: string) => request<Approval>('GET', `/v1/approvals/${encodeURIComponent(id)}`),
    requestChallenge: (id: string, actionsHash: string) =>
      request<{ challenge: string; expires_in: number }>('POST', `${run(id)}/approval-challenge`, {
        actions_hash: actionsHash,
      }),
    approve: (id: string, actionsHash: string, challenge?: string) =>
      request<{ status: string }>('POST', `${run(id)}/approve`, {
        actions_hash: actionsHash,
        ...(challenge ? { challenge } : {}),
      }),
    reject: (id: string, reason: string) =>
      request<{ status: string }>('POST', `${run(id)}/reject?reason=${encodeURIComponent(reason)}`),
    registerDevice: (token: string) =>
      request<{ registered: boolean }>('POST', '/v1/devices', { expo_push_token: token }),
    unregisterDevice: (token: string) =>
      request<{ registered: boolean }>('DELETE', `/v1/devices/${encodeURIComponent(token)}`),
  };
}
