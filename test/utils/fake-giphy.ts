import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const GIPHY_API_KEY = 'test-giphy-key';

export interface FakeGif {
  id: string;
  title: string;
  rating: string;
}

/**
 * In-process stand-in for GIPHY's GIF API (search, trending, by id), with
 * responses shaped like the real ones (sizes as strings, many renditions).
 */
export class FakeGiphy {
  baseUrl = '';
  /** Paths and query strings received, oldest first. */
  readonly requests: URL[] = [];
  /** Answer every request with this status instead (e.g. 500, 429). */
  failWith: number | null = null;
  readonly gifs: FakeGif[] = [
    { id: 'thanks1', title: 'Thank You GIF', rating: 'g' },
    { id: 'thanks2', title: 'Thanks So Much GIF', rating: 'pg' },
    { id: 'wow1', title: 'Wow GIF', rating: 'pg-13' },
    { id: 'rated1', title: 'Thanks Adult GIF', rating: 'r' },
  ];

  private readonly server: Server = createServer((req, res) =>
    this.handle(req, res),
  );

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, resolve));
    const { port } = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', this.baseUrl);
    this.requests.push(url);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (this.failWith) {
      return send(this.failWith, { meta: { status: this.failWith } });
    }
    if (url.searchParams.get('api_key') !== GIPHY_API_KEY) {
      return send(401, { message: 'Unauthorized' });
    }

    const limit = Number(url.searchParams.get('limit') ?? 25);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const page = (all: FakeGif[]) =>
      send(200, {
        data: all.slice(offset, offset + limit).map(toGiphy),
        pagination: {
          total_count: all.length,
          count: Math.min(limit, Math.max(0, all.length - offset)),
          offset,
        },
        meta: { status: 200, msg: 'OK' },
      });

    if (url.pathname === '/v1/gifs/trending') return page(this.gifs);
    if (url.pathname === '/v1/gifs/search') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return page(this.gifs.filter((g) => g.title.toLowerCase().includes(q)));
    }
    const byId = /^\/v1\/gifs\/([^/]+)$/.exec(url.pathname);
    if (byId) {
      const gif = this.gifs.find((g) => g.id === byId[1]);
      return gif
        ? send(200, { data: toGiphy(gif), meta: { status: 200 } })
        : send(404, { data: [], meta: { status: 404, msg: 'Not Found' } });
    }
    send(404, { meta: { status: 404 } });
  }
}

function toGiphy(gif: FakeGif) {
  const media = `https://media.giphy.test/media/${gif.id}`;
  return {
    type: 'gif',
    id: gif.id,
    title: gif.title,
    rating: gif.rating,
    url: `https://giphy.test/gifs/${gif.id}`,
    images: {
      original: { url: `${media}/giphy.gif`, width: '480', height: '360' },
      fixed_width: {
        url: `${media}/200w.gif`,
        width: '200',
        height: '150',
        mp4: `${media}/200w.mp4`,
        webp: `${media}/200w.webp`,
      },
      fixed_width_still: {
        url: `${media}/200w_s.gif`,
        width: '200',
        height: '150',
      },
    },
  };
}
