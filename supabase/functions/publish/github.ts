// GitHub client for the publish function (server side only). Injected fetch keeps it testable.
// Permissions: the token must be a fine-grained token limited to this repository with contents read/write.
// Every write is a single commit that moves the branch only if it still points at the parent commit.

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface FileChange {
  path: string;
  content: string;
  encoding: 'utf-8' | 'base64';
}

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface GitHubConfig {
  token: string;
  repo: string; // "owner/name"
  branch: string;
  fetch: FetchLike;
  apiBase?: string;
}

export function createGitHub(cfg: GitHubConfig) {
  const base = `${cfg.apiBase ?? 'https://api.github.com'}/repos/${cfg.repo}`;

  async function call(method: string, path: string, body?: unknown, accept = 'application/vnd.github+json'): Promise<any> {
    const res = await cfg.fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${cfg.token}`,
        accept,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'portfolio-cms-publisher',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      // The message never includes the token or response bodies, only the status.
      throw new GitHubError(res.status, `GitHub ${method} ${path.split('?')[0]} failed (${res.status})`);
    }
    return accept.includes('raw') ? res.text() : res.json();
  }

  return {
    async headSha(): Promise<string> {
      const ref = await call('GET', `/git/ref/heads/${cfg.branch}`);
      return ref.object.sha as string;
    },

    // Text file at a commit. A missing file is reported as null, not as an error.
    async readText(sha: string, path: string): Promise<string | null> {
      try {
        return await call('GET', `/contents/${path}?ref=${sha}`, undefined, 'application/vnd.github.raw');
      } catch (err) {
        if (err instanceof GitHubError && err.status === 404) return null;
        throw err;
      }
    },

    async exists(sha: string, path: string): Promise<boolean> {
      try {
        await call('GET', `/contents/${path}?ref=${sha}`);
        return true;
      } catch (err) {
        if (err instanceof GitHubError && err.status === 404) return false;
        throw err;
      }
    },

    // One commit with all the changes, then the branch is moved only if it still points at `parent`.
    async commit(parent: string, files: FileChange[], message: string): Promise<string> {
      if (!files.length) throw new GitHubError(400, 'nothing to commit');
      const parentCommit = await call('GET', `/git/commits/${parent}`);
      const tree = [];
      for (const f of files) {
        const blob = await call('POST', '/git/blobs', { content: f.content, encoding: f.encoding });
        tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
      }
      const newTree = await call('POST', '/git/trees', { base_tree: parentCommit.tree.sha, tree });
      const commit = await call('POST', '/git/commits', { message, tree: newTree.sha, parents: [parent] });
      // force:false makes GitHub refuse the update if someone else moved the branch in the meantime.
      await call('PATCH', `/git/refs/heads/${cfg.branch}`, { sha: commit.sha, force: false });
      return commit.sha as string;
    },
  };
}

export type GitHub = ReturnType<typeof createGitHub>;
