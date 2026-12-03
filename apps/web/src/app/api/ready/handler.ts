import { ProductionReadinessError } from '@/server/production-readiness';

export interface ReadyHandlerDependencies {
  checkReadiness(): Promise<void>;
}

function readyResponse(
  body:
    | { status: 'ready'; database: 'ready'; federation: 'ready' }
    | { status: 'not-ready'; database: 'ready' | 'unavailable'; federation: 'unavailable' },
  status: 200 | 503,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export function makeReadyHandler({
  checkReadiness,
}: ReadyHandlerDependencies): () => Promise<Response> {
  return async () => {
    try {
      await checkReadiness();
      return readyResponse(
        { status: 'ready', database: 'ready', federation: 'ready' },
        200,
      );
    } catch (error) {
      return readyResponse(
        {
          status: 'not-ready',
          database: error instanceof ProductionReadinessError && error.component === 'federation' ? 'ready' : 'unavailable',
          federation: 'unavailable',
        },
        503,
      );
    }
  };
}
