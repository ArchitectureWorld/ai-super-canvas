import { legacyControlPlaneMutationNotFound } from '../../../legacy-mutation';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  context: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  if (process.env.NODE_ENV !== 'test') {
    return legacyControlPlaneMutationNotFound();
  }
  const { postSessionRunForTest } = await import('./test-only-handler');
  return postSessionRunForTest(request, context);
}
