import { errorResponse, HttpError } from './http';

export function legacyControlPlaneMutationNotFound(): Response {
  return errorResponse(new HttpError(404, 'not_found', 'Resource not found'));
}
