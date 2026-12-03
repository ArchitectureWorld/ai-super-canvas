import { legacyControlPlaneMutationNotFound } from '../legacy-mutation';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  if (process.env.NODE_ENV !== 'test') {
    return legacyControlPlaneMutationNotFound();
  }
  const { postBootstrapForTest } = await import('./test-only-handler');
  return postBootstrapForTest(request);
}
