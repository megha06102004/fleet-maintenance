import type { Response } from 'express';

const problems = {
  INVALID_INPUT: [400, 'Bad Request', 'Provide a valid email and password.'],
  INVALID_CREDENTIALS: [401, 'Unauthorized', 'Email or password is incorrect.'],
  INVALID_SESSION: [401, 'Unauthorized', 'A valid session is required.'],
  CSRF_REJECTED: [403, 'Forbidden', 'The request did not satisfy the same-origin requirements.'],
  BODY_TOO_LARGE: [413, 'Content Too Large', 'The request body exceeds 4 KiB.'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'Unsupported Media Type', 'Send an uncompressed application/json body in UTF-8.'],
  AUTH_UNAVAILABLE: [503, 'Service Unavailable', 'Authentication is temporarily unavailable.'],
  INTERNAL_ERROR: [500, 'Internal Server Error', 'The request could not be completed.'],
  FORBIDDEN: [403, 'Forbidden', 'The caller does not have permission for this operation.'],
  INVALID_VEHICLE: [400, 'Bad Request', 'Provide valid vehicle fields.'],
  INVALID_VEHICLE_ID: [400, 'Bad Request', 'Provide a valid vehicle ID.'],
  INVALID_QUERY: [400, 'Bad Request', 'Provide valid vehicle list parameters.'],
  VEHICLE_NOT_FOUND: [404, 'Not Found', 'The vehicle was not found.'],
  REGISTRATION_CONFLICT: [409, 'Conflict', 'That registration is already in use.'],
  ODOMETER_REGRESSION: [409, 'Conflict', 'A new odometer reading cannot be lower than the stored reading.'],
  INVALID_ODOMETER_CSV: [400, 'Bad Request', 'Send a valid CSV with the registration,odometer header and at least one data row.'],
  ODOMETER_CSV_TOO_LARGE: [413, 'Content Too Large', 'The CSV may contain at most 64 KiB and 250 data records.'],
  UNSUPPORTED_CSV_MEDIA_TYPE: [415, 'Unsupported Media Type', 'Send an uncompressed text/csv body in UTF-8.'],
  INVALID_SERVICE: [400, 'Bad Request', 'Provide a valid vehicle ID and description.'],
  INVALID_SERVICE_ID: [400, 'Bad Request', 'Provide a valid service record ID.'],
  INVALID_SERVICE_QUERY: [400, 'Bad Request', 'Provide valid service history parameters.'],
  INVALID_TIMELINE_QUERY: [400, 'Bad Request', 'Provide valid timeline pagination parameters.'],
  INVALID_NOTE: [400, 'Bad Request', 'Provide a valid UTF-8 note of 1 to 2000 Unicode code points.'],
  NOTE_BODY_TOO_LARGE: [413, 'Content Too Large', 'The note request body exceeds 25 KiB.'],
  INVALID_ALERT_QUERY: [400, 'Bad Request', 'Provide valid overdue alert page parameters.'],
  INVALID_DASHBOARD_QUERY: [400, 'Bad Request', 'Provide valid dashboard page parameters.'],
  ALERT_NOT_FOUND: [404, 'Not Found', 'The overdue alert was not found.'],
  SERVICE_NOT_FOUND: [404, 'Not Found', 'The service record was not found.'],
  INVALID_TECHNICIAN_ID: [400, 'Bad Request', 'Provide a valid technician ID.'],
  TECHNICIAN_NOT_FOUND: [404, 'Not Found', 'The technician was not found.'],
  INVALID_BOOKING: [400, 'Bad Request', 'Provide a scheduled UTC instant and a valid technician ID.'],
  INVALID_START: [400, 'Bad Request', 'Start does not accept a request body.'],
  BOOKING_STATE_CONFLICT: [409, 'Conflict', 'Only a Due service record may be booked.'],
  START_STATE_CONFLICT: [409, 'Conflict', 'Only a Booked service record may be started.'],
  INVALID_COMPLETION: [400, 'Bad Request', 'Provide a completed UTC instant and a nonnegative safe odometer integer.'],
  COMPLETION_IN_FUTURE: [400, 'Bad Request', 'The completion time cannot be in the future.'],
  COMPLETION_STATE_CONFLICT: [409, 'Conflict', 'Only an In Service record may be completed.'],
  COMPLETION_DATE_REGRESSION: [409, 'Conflict', 'The completion time cannot precede the last service baseline.'],
  COMPLETION_ODOMETER_REGRESSION: [409, 'Conflict', 'The completion odometer cannot be below the last service baseline.'],
  START_SCHEDULE_REQUIRED: [409, 'Conflict', 'A Booked service record must have a valid schedule before it can be started.'],
} as const;

export function problem(response: Response, code: keyof typeof problems) {
  const [status, title, detail] = problems[code];
  response.status(status).type('application/problem+json').json({ type: 'about:blank', title, status, code, detail });
}