import { ObjectId } from 'mongodb';
import type { Principal } from '../auth/principal.ts';

type Actor = Pick<Principal, 'id' | 'role'> | null | undefined;
type AssignedScope = { kind: 'assigned'; technicianId: ObjectId };
export type ServiceScope = { kind: 'denied' } | { kind: 'all' } | AssignedScope;

export function allows(actor: Actor, action: string): boolean {
  if (actor?.role !== 'manager' || !(actor.id instanceof ObjectId)) return false;
  return action === 'vehicle:read' || action === 'vehicle:manage'
    || action === 'service:create' || action === 'assignment:manage' || action === 'service:book' || action === 'service:export'
    || action === 'alerts:manage' || action === 'dashboard:read';
}

export function serviceScope(actor: Actor, action: string): ServiceScope {
  if (actor?.id instanceof ObjectId) {
    if (actor.role === 'manager' && action === 'service:read') return { kind: 'all' };
    if (actor.role === 'technician' && (action === 'service:read' || action === 'service:edit-description' || action === 'service:start' || action === 'service:complete')) {
      return { kind: 'assigned', technicianId: actor.id };
    }
  }
  return { kind: 'denied' };
}

export function assignmentFilter(scope: AssignedScope) {
  if (scope?.kind !== 'assigned' || !(scope.technicianId instanceof ObjectId)) {
    throw new TypeError('Assignment lookup requires an assigned scope with a BSON technician ID.');
  }
  return { technicianId: scope.technicianId };
}

export function assignedRecordFilter(scope: AssignedScope, serviceRecordId: ObjectId) {
  if (!(serviceRecordId instanceof ObjectId)) {
    throw new TypeError('Exact assignment lookup requires a BSON service record ID.');
  }
  return { ...assignmentFilter(scope), serviceRecordId };
}